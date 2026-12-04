import { assert, layer } from "@effect/vitest";
import { TranscriptionService } from "@meeting-assistant/core/transcripts";
import { BotReport } from "@meeting-assistant/domain/meetings/bot-protocol";
import { Meeting } from "@meeting-assistant/domain/meetings/meeting";
import type { MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import { MeetingNotFoundError } from "@meeting-assistant/domain/meetings/meeting.errors";
import {
  GetTranscriptResult,
  SearchTranscriptsResult,
} from "@meeting-assistant/domain/transcripts/transcript";
import {
  NoTranscriptError,
  TranscriptNotReadyError,
} from "@meeting-assistant/domain/transcripts/transcript.errors";
import { Array, DateTime, Duration, Effect } from "effect";
import { TestClock } from "effect/testing";

import {
  alice,
  ApiWithMembersTestLayer,
  bob,
  httpRequest,
  ORIGIN,
  readJson,
  readToolError,
  readToolErrorText,
  readToolResult,
  serveApi,
  toolCall,
} from "../testing/api-harness.ts";
import { FakeBotSessions } from "../testing/fake-bot-sessions.ts";

const CHUNK_MS = 30_000;

let nextMeetingNumber = 5000;

const freshTeamsLink = () => `https://teams.microsoft.com/meet/${nextMeetingNumber++}`;

type Send = Effect.Success<typeof serveApi>;

const sendNotetaker = (send: Send) =>
  Effect.gen(function* () {
    const meeting = yield* readToolResult(
      Meeting,
      yield* send(toolCall(alice, "sendBot", { meetingLink: freshTeamsLink() })),
    );

    const [session] = meeting.botSessions;

    if (session === undefined) {
      return yield* Effect.die("sendBot returned a Meeting without a Bot Session");
    }

    return { meetingId: meeting.id, botSessionId: session.id };
  });

const recordMeeting = (send: Send, minutes: number) =>
  Effect.gen(function* () {
    const bots = yield* FakeBotSessions;
    const sent = yield* sendNotetaker(send);
    const startedAt = yield* DateTime.now;

    yield* bots.report(sent.botSessionId, BotReport.cases.InLobby.make({}));
    yield* bots.report(
      sent.botSessionId,
      BotReport.cases.Admitted.make({ recordingStartedAt: startedAt }),
    );

    yield* bots.record(
      sent.botSessionId,
      Array.makeBy((minutes * 60_000) / CHUNK_MS, (index) => ({
        startedAt: DateTime.addDuration(startedAt, Duration.millis(index * CHUNK_MS)),
        durationMs: CHUNK_MS,
      })),
      [
        { at: startedAt, speaker: "Alice Example", speaking: true },
        {
          at: DateTime.addDuration(startedAt, Duration.seconds(10)),
          speaker: "Alice Example",
          speaking: false,
        },
        {
          at: DateTime.addDuration(startedAt, Duration.seconds(10)),
          speaker: "Bob Example",
          speaking: true,
        },
        {
          at: DateTime.addDuration(startedAt, Duration.seconds(20)),
          speaker: "Bob Example",
          speaking: false,
        },
      ],
    );

    return sent;
  });

const transcribedMeeting = (send: Send, minutes: number) =>
  Effect.gen(function* () {
    const bots = yield* FakeBotSessions;
    const transcription = yield* TranscriptionService;
    const sent = yield* recordMeeting(send, minutes);

    yield* bots.report(sent.botSessionId, BotReport.cases.Left.make({ reason: "meeting_ended" }));
    yield* bots.alarm(sent.botSessionId);

    assert.include(yield* bots.transcriptionRequests, sent.botSessionId);

    yield* transcription.transcribe(sent.botSessionId);

    return sent.meetingId;
  });

const linkOf = (result: GetTranscriptResult) =>
  GetTranscriptResult.guards.Link(result)
    ? Effect.succeed(result)
    : Effect.die("expected a download link, got the Transcript inline");

const inlineOf = (result: GetTranscriptResult) =>
  GetTranscriptResult.guards.Inline(result)
    ? Effect.succeed(result)
    : Effect.die("expected the Transcript inline, got a download link");

const download = (send: Send, url: string) =>
  send(new Request(new URL(url, ORIGIN), { method: "GET" }));

const tamper = (url: string) => {
  const link = new URL(url);
  const token = link.searchParams.get("token") ?? "";
  const [payload = "", signature = ""] = token.split(".");
  const forged = Buffer.from(payload, "base64url").toString().replace(alice.id, bob.id);

  link.searchParams.set("token", `${Buffer.from(forged).toString("base64url")}.${signature}`);

  return link.href;
};

const getTranscript = (meetingId: MeetingId, format: string, delivery?: string) =>
  toolCall(alice, "getTranscript", {
    meetingId,
    format,
    ...(delivery === undefined ? undefined : { delivery }),
  });

layer(ApiWithMembersTestLayer)("Transcripts through the api", (it) => {
  it.effect("getTranscript over MCP returns a short Transcript inline as Markdown", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const meetingId = yield* transcribedMeeting(send, 1);

      const result = yield* inlineOf(
        yield* readToolResult(GetTranscriptResult, yield* send(getTranscript(meetingId, "md"))),
      );

      const meeting = yield* readToolResult(
        Meeting,
        yield* send(toolCall(alice, "getMeeting", { id: meetingId })),
      );

      assert.strictEqual(result.segmentCount, 6);
      assert.include(result.content, "# Transcript");
      assert.include(
        result.content,
        "**Alice Example** (00:00:00): Point 1: we went through the roadmap item by item and agreed on who does what next.",
      );
      assert.include(result.content, "**Bob Example** (00:00:10): Point 2:");
      assert.strictEqual(meeting.botSessions[0]?.state, "done");
    }),
  );

  it.effect("getTranscript over HTTP returns WebVTT", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const meetingId = yield* transcribedMeeting(send, 1);

      const result = yield* inlineOf(
        yield* readJson(
          GetTranscriptResult,
          yield* send(httpRequest(alice, "GET", `/api/transcripts/${meetingId}?format=vtt`)),
        ),
      );

      assert.isTrue(result.content.startsWith("WEBVTT\n\n1\n00:00:00.000 --> 00:00:09.500\n"));
    }),
  );

  it.effect("getTranscript says the Transcript is not ready while the Notetaker records", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const { meetingId } = yield* recordMeeting(send, 1);

      const error = yield* readToolError(
        TranscriptNotReadyError,
        yield* send(getTranscript(meetingId, "md")),
      );

      const overHttp = yield* send(
        httpRequest(alice, "GET", `/api/transcripts/${meetingId}?format=md`),
      );

      assert.strictEqual(error.state, "recording");
      assert.strictEqual(overHttp.status, 409);
    }),
  );

  it.effect("getTranscript says why there is none when nobody let the Notetaker in", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const bots = yield* FakeBotSessions;
      const sent = yield* sendNotetaker(send);

      yield* bots.report(sent.botSessionId, BotReport.cases.NotAdmitted.make({}));

      const error = yield* readToolError(
        NoTranscriptError,
        yield* send(getTranscript(sent.meetingId, "md")),
      );

      assert.strictEqual(error.state, "not_admitted");
      assert.strictEqual(error.reason, "lobby_timeout");
    }),
  );

  it.effect("getTranscript does not show another User's Transcript", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const meetingId = yield* transcribedMeeting(send, 1);

      const error = yield* readToolError(
        MeetingNotFoundError,
        yield* send(toolCall(bob, "getTranscript", { meetingId, format: "md" })),
      );

      const overHttp = yield* send(
        httpRequest(bob, "GET", `/api/transcripts/${meetingId}?format=md`),
      );

      assert.strictEqual(error.meetingId, meetingId);
      assert.strictEqual(overHttp.status, 404);
    }),
  );

  it.effect("a long Transcript comes back as a link that downloads with its token alone", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const meetingId = yield* transcribedMeeting(send, 120);

      const link = yield* linkOf(
        yield* readToolResult(
          GetTranscriptResult,
          yield* send(getTranscript(meetingId, "md", "inline")),
        ),
      );

      const response = yield* download(send, link.url);
      const body = yield* Effect.promise(() => response.text());

      assert.isAbove(link.bytes, 60_000);
      assert.isTrue(link.url.startsWith(`${ORIGIN}/api/transcripts/download?token=`));
      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.headers.get("content-type"), "text/markdown; charset=utf-8");
      assert.match(
        response.headers.get("content-disposition") ?? "",
        /^attachment; filename="transcript-\d{4}-\d{2}-\d{2}-[0-9a-f]{8}\.md"$/,
      );
      assert.isTrue(body.startsWith("# Transcript\n"));
      assert.strictEqual(new TextEncoder().encode(body).byteLength, link.bytes);
    }),
  );

  it.effect("a short Transcript comes back as a link when the caller asks for one", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const meetingId = yield* transcribedMeeting(send, 1);

      const link = yield* linkOf(
        yield* readJson(
          GetTranscriptResult,
          yield* send(
            httpRequest(alice, "GET", `/api/transcripts/${meetingId}?format=json&delivery=link`),
          ),
        ),
      );

      const response = yield* download(send, link.url);

      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.headers.get("content-type"), "application/json; charset=utf-8");
      assert.include(yield* Effect.promise(() => response.text()), `"meetingId": "${meetingId}"`);
    }),
  );

  it.effect("the download link stops working after 15 minutes", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const meetingId = yield* transcribedMeeting(send, 1);

      const link = yield* linkOf(
        yield* readToolResult(
          GetTranscriptResult,
          yield* send(getTranscript(meetingId, "md", "link")),
        ),
      );

      yield* TestClock.adjust(Duration.minutes(14));

      const before = yield* download(send, link.url);

      yield* TestClock.adjust(Duration.minutes(1));

      const after = yield* download(send, link.url);

      assert.strictEqual(before.status, 200);
      assert.strictEqual(after.status, 410);
      assert.include(yield* Effect.promise(() => after.text()), "expired");
    }),
  );

  it.effect("a download link whose token was changed is refused", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const meetingId = yield* transcribedMeeting(send, 1);

      const link = yield* linkOf(
        yield* readToolResult(
          GetTranscriptResult,
          yield* send(getTranscript(meetingId, "md", "link")),
        ),
      );

      const forged = yield* download(send, tamper(link.url));
      const garbage = yield* download(send, "/api/transcripts/download?token=nonsense");
      const missing = yield* download(send, "/api/transcripts/download");

      assert.strictEqual(forged.status, 403);
      assert.strictEqual(garbage.status, 403);
      assert.strictEqual(missing.status, 400);
    }),
  );

  it.effect("searchTranscripts over MCP finds what was said, by whom and when, newest first", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      yield* TestClock.adjust(Duration.days(1));

      const startedAt = yield* DateTime.now;
      const meetingId = yield* transcribedMeeting(send, 1);

      const saidAt = (seconds: number) =>
        DateTime.formatIso(DateTime.addDuration(startedAt, Duration.seconds(seconds)));

      const result = yield* readToolResult(
        SearchTranscriptsResult,
        yield* send(
          toolCall(alice, "searchTranscripts", {
            query: "ROADMAP",
            speaker: "bob example",
            from: DateTime.formatIso(startedAt),
          }),
        ),
      );

      assert.deepStrictEqual(
        result.matches.map((match) => [
          match.meetingId,
          match.meetingTitle,
          match.speaker,
          match.startMs,
          DateTime.formatIso(match.at),
        ]),
        [
          [meetingId, null, "Bob Example", 50_000, saidAt(50)],
          [meetingId, null, "Bob Example", 30_000, saidAt(30)],
          [meetingId, null, "Bob Example", 10_000, saidAt(10)],
        ],
      );
      assert.include(result.matches[0]?.snippet, "Point 6: we went through the **roadmap**");
      assert.isFalse(result.more);
    }),
  );

  it.effect("searchTranscripts over HTTP keeps to the limit and says there are more", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      yield* TestClock.adjust(Duration.days(1));

      const startedAt = yield* DateTime.now;

      yield* transcribedMeeting(send, 1);

      const result = yield* readJson(
        SearchTranscriptsResult,
        yield* send(
          httpRequest(
            alice,
            "GET",
            `/api/transcripts/search?${new URLSearchParams({
              query: "roadmap",
              from: DateTime.formatIso(startedAt),
              limit: "4",
            }).toString()}`,
          ),
        ),
      );

      assert.deepStrictEqual(
        result.matches.map((match) => match.startMs),
        [50_000, 40_000, 30_000, 20_000],
      );
      assert.isTrue(result.more);
    }),
  );

  it.effect("searchTranscripts never shows a Meeting the caller has no Access to", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      yield* transcribedMeeting(send, 1);

      const byOwner = yield* readToolResult(
        SearchTranscriptsResult,
        yield* send(toolCall(alice, "searchTranscripts", { query: "roadmap", limit: 1 })),
      );

      const byOther = yield* readToolResult(
        SearchTranscriptsResult,
        yield* send(toolCall(bob, "searchTranscripts", { query: "roadmap" })),
      );

      assert.strictEqual(byOwner.matches.length, 1);
      assert.deepStrictEqual(byOther.matches, []);
      assert.isFalse(byOther.more);
    }),
  );

  it.effect("searchTranscripts refuses an empty query and says what to pass", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      const overMcp = yield* readToolErrorText(
        yield* send(toolCall(alice, "searchTranscripts", { query: "   " })),
      );

      const blank = yield* send(httpRequest(alice, "GET", "/api/transcripts/search?query=%20%20"));
      const missing = yield* send(httpRequest(alice, "GET", "/api/transcripts/search"));

      assert.include(overMcp, "Pass at least one word to search for");
      assert.strictEqual(blank.status, 400);
      assert.strictEqual(missing.status, 400);
    }),
  );
});

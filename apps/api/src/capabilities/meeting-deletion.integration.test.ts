import { assert, layer } from "@effect/vitest";
import { RecordingArchive } from "@meeting-assistant/core/meetings";
import { DeletionService, TranscriptionService } from "@meeting-assistant/core/transcripts";
import type { User } from "@meeting-assistant/domain/identity/user";
import { BotReport } from "@meeting-assistant/domain/meetings/bot-protocol";
import { Meeting, MeetingDeletion } from "@meeting-assistant/domain/meetings/meeting";
import type { BotSessionId, MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import { MeetingNotFoundError } from "@meeting-assistant/domain/meetings/meeting.errors";
import { OrganizationPolicy } from "@meeting-assistant/domain/organization/organization";
import { GetTranscriptResult } from "@meeting-assistant/domain/transcripts/transcript";
import { DateTime, Duration, Effect } from "effect";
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
import { ArchivedSpeechToText } from "../testing/archived-speech-to-text.ts";
import { FakeBotSessions } from "../testing/fake-bot-sessions.ts";

const CHUNK_MS = 30_000;

let nextMeetingNumber = 9100;

const freshTeamsLink = () => `https://teams.microsoft.com/meet/${nextMeetingNumber++}`;

type Send = Effect.Success<typeof serveApi>;

interface Sent {
  readonly meetingId: MeetingId;
  readonly botSessionId: BotSessionId;
}

const recording = (send: Send, owner: User) =>
  Effect.gen(function* () {
    const bots = yield* FakeBotSessions;

    const meeting = yield* readToolResult(
      Meeting,
      yield* send(toolCall(owner, "sendBot", { meetingLink: freshTeamsLink() })),
    );

    const [session] = meeting.botSessions;

    if (session === undefined) {
      return yield* Effect.die("sendBot returned a Meeting without a Bot Session");
    }

    const startedAt = yield* DateTime.now;

    yield* bots.report(session.id, BotReport.cases.InLobby.make({}));
    yield* bots.report(
      session.id,
      BotReport.cases.Admitted.make({ recordingStartedAt: startedAt }),
    );
    yield* bots.record(
      session.id,
      [0, 1].map((index) => ({
        startedAt: DateTime.addDuration(startedAt, Duration.millis(index * CHUNK_MS)),
        durationMs: CHUNK_MS,
      })),
      [{ at: startedAt, speaker: owner.name, speaking: true }],
    );

    return { meetingId: meeting.id, botSessionId: session.id } satisfies Sent;
  });

const transcribed = (send: Send, owner: User) =>
  Effect.gen(function* () {
    const bots = yield* FakeBotSessions;
    const transcription = yield* TranscriptionService;
    const sent = yield* recording(send, owner);

    yield* bots.report(sent.botSessionId, BotReport.cases.Left.make({ reason: "meeting_ended" }));
    yield* bots.alarm(sent.botSessionId);
    yield* transcription.transcribe(sent.botSessionId);

    return sent;
  });

const deleteOverMcp = (send: Send, user: User, id: MeetingId) =>
  send(toolCall(user, "deleteMeeting", { id }));

const deleted = (send: Send, user: User, id: MeetingId) =>
  Effect.flatMap(deleteOverMcp(send, user, id), (response) =>
    readToolResult(MeetingDeletion, response),
  );

const meetingStatus = (send: Send, user: User, id: MeetingId) =>
  Effect.map(send(httpRequest(user, "GET", `/api/meetings/${id}`)), (response) => response.status);

const transcriptStatus = (send: Send, user: User, id: MeetingId) =>
  Effect.map(
    send(httpRequest(user, "GET", `/api/transcripts/${id}?format=md`)),
    (response) => response.status,
  );

const storedParts = (sent: Sent) =>
  Effect.gen(function* () {
    const archive = yield* RecordingArchive;
    const rawResults = yield* ArchivedSpeechToText;
    const recorded = yield* archive.read(sent.botSessionId);

    return {
      chunks: recorded.chunks.length,
      turns: recorded.speakerTimeline.length,
      raw: yield* rawResults.holds(sent.botSessionId),
    };
  });

const nothingStored = { chunks: 0, turns: 0, raw: false };

const becomeAdmin = (send: Send) =>
  Effect.flatMap(send(toolCall(alice, "getOrgPolicy", {})), (response) =>
    readToolResult(OrganizationPolicy, response),
  );

const sweep = Effect.flatMap(DeletionService, (deletion) => deletion.deleteExpired);

layer(ApiWithMembersTestLayer)("Deleting Meetings through the api", (it) => {
  it.effect("the Owner deletes a Meeting with its Recording, Transcript and download link", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const sent = yield* transcribed(send, bob);

      const link = yield* readToolResult(
        GetTranscriptResult,
        yield* send(
          toolCall(bob, "getTranscript", {
            meetingId: sent.meetingId,
            format: "md",
            delivery: "link",
          }),
        ),
      );

      const before = yield* storedParts(sent);
      const result = yield* deleted(send, bob, sent.meetingId);
      const again = yield* deleted(send, bob, sent.meetingId);

      const transcriptError = yield* readToolError(
        MeetingNotFoundError,
        yield* send(toolCall(bob, "getTranscript", { meetingId: sent.meetingId, format: "md" })),
      );

      const downloaded = GetTranscriptResult.guards.Link(link)
        ? yield* send(new Request(new URL(link.url, ORIGIN), { method: "GET" }))
        : yield* Effect.die("expected a download link");

      assert.deepStrictEqual(before, { chunks: 2, turns: 1, raw: true });
      assert.deepStrictEqual([result.id, result.deleted], [sent.meetingId, true]);
      assert.isFalse(again.deleted);
      assert.deepStrictEqual(yield* storedParts(sent), nothingStored);
      assert.strictEqual(yield* meetingStatus(send, bob, sent.meetingId), 404);
      assert.strictEqual(transcriptError.meetingId, sent.meetingId);
      assert.strictEqual(downloaded.status, 404);
    }),
  );

  it.effect("an Admin deletes another Member's Meeting over HTTP", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      yield* becomeAdmin(send);

      const sent = yield* transcribed(send, bob);

      const result = yield* readJson(
        MeetingDeletion,
        yield* send(httpRequest(alice, "DELETE", `/api/meetings/${sent.meetingId}`)),
      );

      assert.isTrue(result.deleted);
      assert.deepStrictEqual(yield* storedParts(sent), nothingStored);
      assert.strictEqual(yield* meetingStatus(send, bob, sent.meetingId), 404);
      assert.strictEqual(yield* transcriptStatus(send, bob, sent.meetingId), 404);
    }),
  );

  it.effect("refuses a Member who is neither its Owner nor an Admin and deletes nothing", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const shared = yield* transcribed(send, alice);
      const unshared = yield* transcribed(send, alice);

      yield* send(
        toolCall(alice, "shareMeeting", { id: shared.meetingId, memberEmail: bob.email }),
      );

      const refusal = yield* readToolErrorText(yield* deleteOverMcp(send, bob, shared.meetingId));

      const overHttp = yield* send(httpRequest(bob, "DELETE", `/api/meetings/${shared.meetingId}`));
      const hidden = yield* deleted(send, bob, unshared.meetingId);

      assert.strictEqual(
        refusal,
        "Only the Owner of this Meeting or an Admin can delete it. Ask its Owner or an Admin.",
      );
      assert.strictEqual(overHttp.status, 403);
      assert.isFalse(hidden.deleted);
      assert.deepStrictEqual(yield* storedParts(shared), { chunks: 2, turns: 1, raw: true });
      assert.strictEqual(yield* transcriptStatus(send, alice, shared.meetingId), 200);
      assert.strictEqual(yield* transcriptStatus(send, alice, unshared.meetingId), 200);
    }),
  );

  it.effect("refuses while the Notetaker records and keeps the audio", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const sent = yield* recording(send, bob);

      const refusal = yield* readToolErrorText(yield* deleteOverMcp(send, bob, sent.meetingId));

      const overHttp = yield* send(httpRequest(bob, "DELETE", `/api/meetings/${sent.meetingId}`));

      assert.include(refusal, "The Notetaker is still busy with this Meeting.");
      assert.strictEqual(overHttp.status, 409);
      assert.strictEqual((yield* storedParts(sent)).chunks, 2);
      assert.strictEqual(yield* meetingStatus(send, bob, sent.meetingId), 200);
    }),
  );

  it.effect("the retention sweep deletes only Meetings past the Retention period", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const old = yield* transcribed(send, bob);

      yield* TestClock.adjust(Duration.days(60));

      const recent = yield* transcribed(send, bob);
      const attended = yield* recording(send, bob);

      yield* TestClock.adjust(Duration.days(31));

      const swept = yield* sweep;

      assert.isAtLeast(swept, 1);
      assert.deepStrictEqual(yield* storedParts(old), nothingStored);
      assert.strictEqual(yield* meetingStatus(send, bob, old.meetingId), 404);
      assert.deepStrictEqual(yield* storedParts(recent), { chunks: 2, turns: 1, raw: true });
      assert.strictEqual(yield* transcriptStatus(send, bob, recent.meetingId), 200);
      assert.strictEqual(yield* meetingStatus(send, bob, attended.meetingId), 200);
      assert.strictEqual((yield* storedParts(attended)).chunks, 2);
    }),
  );

  it.effect("a shorter Retention period applies on the next sweep", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      yield* becomeAdmin(send);

      const sent = yield* transcribed(send, bob);

      yield* TestClock.adjust(Duration.days(40));
      yield* sweep;

      const kept = yield* transcriptStatus(send, bob, sent.meetingId);

      yield* send(toolCall(alice, "setOrgPolicy", { retentionDays: 30 }));
      yield* sweep;

      const after = yield* meetingStatus(send, bob, sent.meetingId);

      yield* send(toolCall(alice, "setOrgPolicy", { retentionDays: 90 }));

      assert.strictEqual(kept, 200);
      assert.strictEqual(after, 404);
      assert.deepStrictEqual(yield* storedParts(sent), nothingStored);
    }),
  );
});

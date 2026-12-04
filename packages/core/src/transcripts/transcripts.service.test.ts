import { assert, describe, it } from "@effect/vitest";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { BotSessionId, MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import type { BotSessionState, HistoryReason } from "@meeting-assistant/domain/meetings/meeting";
import { MeetingNotFoundError } from "@meeting-assistant/domain/meetings/meeting.errors";
import {
  GetTranscriptResult,
  SearchQuery,
  Segment,
} from "@meeting-assistant/domain/transcripts/transcript";
import { TranscriptId } from "@meeting-assistant/domain/transcripts/transcript";
import { Array as Arr, DateTime, Effect, Layer, Option, Ref } from "effect";

import { MeetingsService } from "../meetings/index.ts";
import { TranscriptLinks } from "./transcript-links.ts";
import type { TranscriptLinkClaims, TranscriptLinkRequest } from "./transcript-links.ts";
import { TranscriptStore } from "./transcript.store.ts";
import type { FoundSegment, SegmentSearch, StoredTranscript } from "./transcript.store.ts";
import { TranscriptLinkInvalidError } from "./transcripts.errors.ts";
import { TranscriptsService } from "./transcripts.service.ts";

const alice = UserId.make("user-alice");

const meetingId = MeetingId.make("0b7e1d2c-3a4f-4b5c-8d6e-7f8091a2b3c4");

const botSessionId = BotSessionId.make("6c1f3a52-2b4e-4d7a-9f0e-1a2b3c4d5e6f");

const expiresAt = DateTime.makeUnsafe("2026-12-04T12:15:00.000Z");

const transcriptWith = (segments: ReadonlyArray<Segment>): StoredTranscript => ({
  id: TranscriptId.make("9d8c7b6a-5f4e-4d3c-8b2a-190807060504"),
  meetingId,
  botSessionId,
  recordingStartedAt: DateTime.makeUnsafe("2026-12-04T10:00:00.000Z"),
  speakers: ["Alice", "Bob"],
  segments,
  createdAt: DateTime.makeUnsafe("2026-12-04T11:00:00.000Z"),
});

const short = transcriptWith([
  new Segment({ speaker: "Alice", startMs: 1_000, endMs: 4_000, text: "Welcome everyone." }),
  new Segment({ speaker: "Bob", startMs: 5_000, endMs: 7_000, text: "Thanks, Alice." }),
]);

const long = transcriptWith(
  Array.from(
    { length: 1_000 },
    (_, index) =>
      new Segment({
        speaker: index % 2 === 0 ? "Alice" : "Bob",
        startMs: index * 10_000,
        endMs: index * 10_000 + 9_000,
        text: "We went through the roadmap item by item and agreed on the next steps.",
      }),
  ),
);

const shortMarkdown = [
  "# Transcript",
  "",
  "Recorded 2026-12-04 10:00 UTC. Speakers: Alice, Bob.",
  "",
  "**Alice** (00:00:01): Welcome everyone.",
  "",
  "**Bob** (00:00:05): Thanks, Alice.",
  "",
].join("\n");

const linkOf = (result: GetTranscriptResult) =>
  GetTranscriptResult.guards.Link(result)
    ? Effect.succeed(result)
    : Effect.die("expected a download link, got the Transcript inline");

const latest = (state: BotSessionState, reason: HistoryReason) =>
  Layer.mock(MeetingsService)({
    requireAccess: (userId, id) =>
      userId === alice
        ? Effect.succeed({
            meetingId: id,
            latestBotSession: Option.some({ id: botSessionId, state, reason }),
          })
        : Effect.fail(new MeetingNotFoundError({ meetingId: id })),
  });

const storing = (stored: Option.Option<StoredTranscript>) =>
  Layer.mock(TranscriptStore)({
    findLatestForMeeting: (id) =>
      Effect.succeed(Option.filter(stored, (transcript) => transcript.meetingId === id)),
  });

const linkFor = ({ userId, meetingId, format }: TranscriptLinkRequest) =>
  `https://notes.example.com/api/transcripts/download?token=${userId}.${meetingId}.${format}`;

const Links = Layer.mock(TranscriptLinks)({
  sign: (request) => Effect.succeed({ url: linkFor(request), expiresAt }),
  verify: (token) => {
    const [userId, id, format] = token.split(".");

    return token.startsWith("user-") && (format === "md" || format === "vtt" || format === "json")
      ? Effect.succeed<TranscriptLinkClaims>({
          userId: UserId.make(userId ?? ""),
          meetingId: MeetingId.make(id ?? ""),
          format,
          expiresAt,
        })
      : Effect.fail(new TranscriptLinkInvalidError({ reason: "bad_signature" }));
  },
});

const serviceWith = (
  meetings: Layer.Layer<MeetingsService>,
  stored: Option.Option<StoredTranscript>,
) => TranscriptsService.layer.pipe(Layer.provide([meetings, storing(stored), Links]));

describe("TranscriptsService.read", () => {
  it.effect("returns a short Transcript inline", () =>
    Effect.gen(function* () {
      const transcripts = yield* TranscriptsService;

      const result = yield* transcripts.read(alice, meetingId, "md", "auto");

      assert.deepStrictEqual(
        result,
        GetTranscriptResult.cases.Inline.make({
          format: "md",
          content: shortMarkdown,
          segmentCount: 2,
        }),
      );
    }).pipe(Effect.provide(serviceWith(latest("done", "transcribed"), Option.some(short)))),
  );

  it.effect("returns a download link when the caller asks for one", () =>
    Effect.gen(function* () {
      const transcripts = yield* TranscriptsService;

      const link = yield* linkOf(yield* transcripts.read(alice, meetingId, "vtt", "link"));

      assert.strictEqual(link.format, "vtt");
      assert.strictEqual(link.url, linkFor({ userId: alice, meetingId, format: "vtt" }));
      assert.isTrue(DateTime.Equivalence(link.expiresAt, expiresAt));
      assert.isAbove(link.bytes, 0);
    }).pipe(Effect.provide(serviceWith(latest("done", "transcribed"), Option.some(short)))),
  );

  it.effect("returns a link for a Transcript over 60 KB even when inline was asked for", () =>
    Effect.gen(function* () {
      const transcripts = yield* TranscriptsService;

      const link = yield* linkOf(yield* transcripts.read(alice, meetingId, "md", "inline"));

      assert.strictEqual(link.url, linkFor({ userId: alice, meetingId, format: "md" }));
      assert.isAbove(link.bytes, 60_000);
    }).pipe(Effect.provide(serviceWith(latest("done", "transcribed"), Option.some(long)))),
  );

  it.effect("refuses a Meeting the caller has no Access to", () =>
    Effect.gen(function* () {
      const transcripts = yield* TranscriptsService;

      const error = yield* transcripts
        .read(UserId.make("user-mallory"), meetingId, "md", "auto")
        .pipe(Effect.flip);

      assert.strictEqual(error._tag, "MeetingNotFoundError");
    }).pipe(Effect.provide(serviceWith(latest("done", "transcribed"), Option.some(short)))),
  );

  it.effect("says the Transcript is not ready while the Notetaker records", () =>
    Effect.gen(function* () {
      const transcripts = yield* TranscriptsService;

      const error = yield* transcripts.read(alice, meetingId, "md", "auto").pipe(Effect.flip);

      assert.strictEqual(error._tag, "TranscriptNotReadyError");
      assert.deepInclude(error, { meetingId, state: "recording" });
    }).pipe(Effect.provide(serviceWith(latest("recording", "admitted"), Option.none()))),
  );

  it.effect("says why there is no Transcript when the Notetaker was not let in", () =>
    Effect.gen(function* () {
      const transcripts = yield* TranscriptsService;

      const error = yield* transcripts.read(alice, meetingId, "md", "auto").pipe(Effect.flip);

      assert.strictEqual(error._tag, "NoTranscriptError");
      assert.deepInclude(error, { meetingId, state: "not_admitted", reason: "lobby_timeout" });
    }).pipe(Effect.provide(serviceWith(latest("not_admitted", "lobby_timeout"), Option.none()))),
  );
});

describe("TranscriptsService.readForLink", () => {
  it.effect("renders the format the link was signed for", () =>
    Effect.gen(function* () {
      const transcripts = yield* TranscriptsService;

      const rendered = yield* transcripts.readForLink(`${alice}.${meetingId}.md`);

      assert.deepStrictEqual(rendered, {
        format: "md",
        fileName: "transcript-2026-12-04-0b7e1d2c.md",
        content: shortMarkdown,
      });
    }).pipe(Effect.provide(serviceWith(latest("done", "transcribed"), Option.some(short)))),
  );

  it.effect("refuses a token the signer does not accept", () =>
    Effect.gen(function* () {
      const transcripts = yield* TranscriptsService;

      const error = yield* transcripts.readForLink("forged").pipe(Effect.flip);

      assert.strictEqual(error._tag, "TranscriptLinkInvalidError");
    }).pipe(Effect.provide(serviceWith(latest("done", "transcribed"), Option.some(short)))),
  );

  it.effect("checks Access again for the User the link was signed for", () =>
    Effect.gen(function* () {
      const transcripts = yield* TranscriptsService;

      const error = yield* transcripts
        .readForLink(`user-mallory.${meetingId}.md`)
        .pipe(Effect.flip);

      assert.strictEqual(error._tag, "MeetingNotFoundError");
    }).pipe(Effect.provide(serviceWith(latest("done", "transcribed"), Option.some(short)))),
  );
});

const untitledMeetingId = MeetingId.make("1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d");

const foundIn = (id: MeetingId, index: number): FoundSegment => ({
  meetingId: id,
  speaker: "Ana",
  at: DateTime.makeUnsafe(`2026-12-04T10:${String(59 - index).padStart(2, "0")}:00.000Z`),
  startMs: index * 1_000,
  snippet: `**umowa** ${index}`,
});

const searching = (found: ReadonlyArray<FoundSegment>) =>
  Effect.gen(function* () {
    const searches = yield* Ref.make<ReadonlyArray<SegmentSearch>>([]);

    const layer = TranscriptsService.layer.pipe(
      Layer.provide([
        Layer.mock(MeetingsService)({
          listRecordedMeetings: (userId) =>
            Effect.succeed(
              userId === alice
                ? [
                    { meetingId, title: Option.some("Umowa z Acme") },
                    { meetingId: untitledMeetingId, title: Option.none() },
                  ]
                : [],
            ),
        }),
        Layer.mock(TranscriptStore)({
          search: (search) =>
            Effect.as(
              Ref.update(searches, (all) => [...all, search]),
              found.filter((segment) => search.meetingIds.includes(segment.meetingId)),
            ),
        }),
        Links,
      ]),
    );

    return { layer, searches };
  });

describe("TranscriptsService.search", () => {
  it.effect("searches the recorded Meetings the caller reads and names each one", () =>
    Effect.gen(function* () {
      const { layer, searches } = yield* searching([
        foundIn(meetingId, 0),
        foundIn(untitledMeetingId, 1),
      ]);

      const result = yield* Effect.flatMap(TranscriptsService, (transcripts) =>
        transcripts.search(alice, {
          query: SearchQuery.make("umowa"),
          speaker: "Ana",
          from: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
        }),
      ).pipe(Effect.provide(layer));

      const [search] = yield* Ref.get(searches);

      assert.deepStrictEqual(search?.meetingIds, [meetingId, untitledMeetingId]);
      assert.deepStrictEqual(search?.speaker, Option.some("Ana"));
      assert.deepStrictEqual(
        Option.map(search?.from ?? Option.none(), DateTime.formatIso),
        Option.some("2026-12-01T00:00:00.000Z"),
      );
      assert.deepStrictEqual(search?.to, Option.none());
      assert.deepStrictEqual(
        result.matches.map((match) => [match.meetingTitle, match.snippet]),
        [
          ["Umowa z Acme", "**umowa** 0"],
          [null, "**umowa** 1"],
        ],
      );
      assert.isFalse(result.more);
    }),
  );

  it.effect("returns up to 20 matches by default and says when there were more", () =>
    Effect.gen(function* () {
      const { layer, searches } = yield* searching(
        Arr.makeBy(30, (index) => foundIn(meetingId, index)),
      );

      const result = yield* Effect.flatMap(TranscriptsService, (transcripts) =>
        transcripts.search(alice, { query: SearchQuery.make("umowa") }),
      ).pipe(Effect.provide(layer));

      const [search] = yield* Ref.get(searches);

      assert.strictEqual(search?.limit, 21);
      assert.strictEqual(result.matches.length, 20);
      assert.isTrue(result.more);
    }),
  );

  it.effect("says there are no more when exactly the limit matched", () =>
    Effect.gen(function* () {
      const { layer } = yield* searching(Arr.makeBy(5, (index) => foundIn(meetingId, index)));

      const result = yield* Effect.flatMap(TranscriptsService, (transcripts) =>
        transcripts.search(alice, { query: SearchQuery.make("umowa"), limit: 5 }),
      ).pipe(Effect.provide(layer));

      assert.strictEqual(result.matches.length, 5);
      assert.isFalse(result.more);
    }),
  );

  it.effect("finds nothing for someone who reads no recorded Meeting", () =>
    Effect.gen(function* () {
      const { layer } = yield* searching([foundIn(meetingId, 0)]);

      const result = yield* Effect.flatMap(TranscriptsService, (transcripts) =>
        transcripts.search(UserId.make("user-mallory"), { query: SearchQuery.make("umowa") }),
      ).pipe(Effect.provide(layer));

      assert.deepStrictEqual(result.matches, []);
    }),
  );
});

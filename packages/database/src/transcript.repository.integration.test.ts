import { assert, describe, layer } from "@effect/vitest";
import { TranscriptStore } from "@meeting-assistant/core/transcripts";
import type { NewTranscript } from "@meeting-assistant/core/transcripts";
import { BotSessionId, MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import { Segment } from "@meeting-assistant/domain/transcripts/transcript";
import { Array, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

import { PgTestLayer } from "./testing/pg-test.ts";
import { TranscriptRepositoryLayer } from "./transcript.repository.ts";

const meetingId = MeetingId.make("0b7e1d2c-3a4f-4b5c-8d6e-7f8091a2b3c4");

const otherMeetingId = MeetingId.make("1c8f2e3d-4b5a-4c6d-9e7f-8091a2b3c4d5");

const firstSession = BotSessionId.make("6c1f3a52-2b4e-4d7a-9f0e-1a2b3c4d5e6f");

const replacedSession = BotSessionId.make("c27f9ab8-8bae-4d3a-9f6e-708192a3b4c5");

const rejoinSession = BotSessionId.make("7d2a4b63-3c5f-4e8b-8a1f-2b3c4d5e6f70");

const segment = (speaker: string, startMs: number, endMs: number, text: string) =>
  new Segment({ speaker, startMs, endMs, text });

const transcript = (overrides: Partial<NewTranscript> = {}): NewTranscript => ({
  meetingId,
  botSessionId: firstSession,
  recordingStartedAt: DateTime.makeUnsafe("2026-12-04T10:00:00.000Z"),
  speakers: ["Alice", "Bob"],
  segments: [
    segment("Alice", 1_000, 19_000, "Welcome everyone."),
    segment("Bob", 26_000, 40_000, "Thanks, Alice."),
  ],
  createdAt: DateTime.makeUnsafe("2026-12-04T11:00:00.000Z"),
  ...overrides,
});

const plain = (segments: ReadonlyArray<Segment>) =>
  segments.map(({ speaker, startMs, endMs, text }) => ({ speaker, startMs, endMs, text }));

const Count = Schema.Struct({ transcripts: Schema.Int, segments: Schema.Int });

const countFor = (botSessionId: BotSessionId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    return yield* SqlSchema.findOne({
      Request: Schema.String,
      Result: Count,
      execute: (id) => sql`
        select
          (select count(*)::int from "transcripts" where "botSessionId" = ${id}) as "transcripts",
          (select count(*)::int from "transcript_segments" "s"
            join "transcripts" "t" on "t"."id" = "s"."transcriptId"
            where "t"."botSessionId" = ${id}) as "segments"
      `,
    })(botSessionId);
  });

const latestFor = (id: MeetingId) =>
  Effect.gen(function* () {
    const store = yield* TranscriptStore;
    const found = yield* store.findLatestForMeeting(id);
    assert.isTrue(Option.isSome(found));

    return Option.getOrThrow(found);
  });

const TranscriptStoreOnPostgres = TranscriptRepositoryLayer.pipe(Layer.provideMerge(PgTestLayer));

describe("TranscriptStore on Postgres", () => {
  layer(TranscriptStoreOnPostgres)((it) => {
    it.effect("stores a Transcript and reads it back with its Segments in order", () =>
      Effect.gen(function* () {
        const store = yield* TranscriptStore;

        const id = yield* store.replace(transcript());
        const found = yield* latestFor(meetingId);

        assert.strictEqual(found.id, id);
        assert.strictEqual(found.botSessionId, firstSession);
        assert.strictEqual(
          DateTime.formatIso(found.recordingStartedAt),
          "2026-12-04T10:00:00.000Z",
        );
        assert.strictEqual(DateTime.formatIso(found.createdAt), "2026-12-04T11:00:00.000Z");
        assert.deepStrictEqual(found.speakers, ["Alice", "Bob"]);
        assert.deepStrictEqual(plain(found.segments), [
          { speaker: "Alice", startMs: 1_000, endMs: 19_000, text: "Welcome everyone." },
          { speaker: "Bob", startMs: 26_000, endMs: 40_000, text: "Thanks, Alice." },
        ]);
      }),
    );

    it.effect("leaves one Transcript and one set of Segments when replaced twice", () =>
      Effect.gen(function* () {
        const store = yield* TranscriptStore;

        yield* store.replace(
          transcript({ meetingId: otherMeetingId, botSessionId: replacedSession }),
        );
        yield* store.replace(
          transcript({
            meetingId: otherMeetingId,
            botSessionId: replacedSession,
            speakers: ["Alice"],
            segments: [segment("Alice", 500, 2_000, "Again.")],
            createdAt: DateTime.makeUnsafe("2026-12-04T12:00:00.000Z"),
          }),
        );

        const found = yield* latestFor(otherMeetingId);

        assert.deepStrictEqual(yield* countFor(replacedSession), { transcripts: 1, segments: 1 });
        assert.deepStrictEqual(found.speakers, ["Alice"]);
        assert.deepStrictEqual(plain(found.segments), [
          { speaker: "Alice", startMs: 500, endMs: 2_000, text: "Again." },
        ]);
        assert.strictEqual(DateTime.formatIso(found.createdAt), "2026-12-04T12:00:00.000Z");
      }),
    );

    it.effect("leaves one Transcript when two replaces race", () =>
      Effect.gen(function* () {
        const store = yield* TranscriptStore;
        const racing = BotSessionId.make("8e3b5c74-4d6a-4f9c-9b2a-3c4d5e6f7081");

        yield* Effect.all(
          Array.makeBy(4, (index) =>
            store.replace(
              transcript({
                botSessionId: racing,
                segments: [segment("Alice", index, index + 1, `run ${index}`)],
              }),
            ),
          ),
          { concurrency: "unbounded" },
        );

        assert.deepStrictEqual(yield* countFor(racing), { transcripts: 1, segments: 1 });
      }),
    );

    it.effect("finds the newest Transcript of a Meeting", () =>
      Effect.gen(function* () {
        const store = yield* TranscriptStore;
        const rejoined = MeetingId.make("2d9a3f4e-5c6b-4d7e-8f80-91a2b3c4d5e6");

        yield* store.replace(
          transcript({
            meetingId: rejoined,
            botSessionId: BotSessionId.make("9f4c6d85-5e7b-4a0d-8c3b-4d5e6f708192"),
            createdAt: DateTime.makeUnsafe("2026-12-04T11:00:00.000Z"),
          }),
        );
        yield* store.replace(
          transcript({
            meetingId: rejoined,
            botSessionId: rejoinSession,
            createdAt: DateTime.makeUnsafe("2026-12-04T13:00:00.000Z"),
          }),
        );

        assert.strictEqual((yield* latestFor(rejoined)).botSessionId, rejoinSession);
      }),
    );

    it.effect("finds nothing for a Meeting without a Transcript", () =>
      Effect.gen(function* () {
        const store = yield* TranscriptStore;

        const found = yield* store.findLatestForMeeting(
          MeetingId.make("3e0b4a5f-6d7c-4e8f-9a91-a2b3c4d5e6f7"),
        );

        assert.isTrue(Option.isNone(found));
      }),
    );

    it.effect("stores a Transcript with no Segments", () =>
      Effect.gen(function* () {
        const store = yield* TranscriptStore;
        const silent = MeetingId.make("4f1c5b60-7e8d-4f90-8ba2-b3c4d5e6f708");

        yield* store.replace(
          transcript({
            meetingId: silent,
            botSessionId: BotSessionId.make("a05d7e96-6f8c-4b1e-9d4c-5e6f708192a3"),
            speakers: [],
            segments: [],
          }),
        );

        assert.deepStrictEqual((yield* latestFor(silent)).segments, []);
      }),
    );

    it.effect("stores the Segments of a four-hour meeting", () =>
      Effect.gen(function* () {
        const store = yield* TranscriptStore;
        const long = MeetingId.make("5a2d6c71-8f9e-4a01-9cb3-c4d5e6f70819");

        const segments = Array.makeBy(5_000, (index) =>
          segment(
            index % 2 === 0 ? "Alice" : "Bob",
            index * 2_880,
            index * 2_880 + 2_000,
            `line ${index}`,
          ),
        );

        yield* store.replace(
          transcript({
            meetingId: long,
            botSessionId: BotSessionId.make("b16e8fa7-7a9d-4c2f-8e5d-6f708192a3b4"),
            segments,
          }),
        );

        const found = yield* latestFor(long);
        assert.strictEqual(found.segments.length, 5_000);
        assert.deepStrictEqual(plain(found.segments.slice(4_998)), plain(segments.slice(4_998)));
      }),
    );
  });
});

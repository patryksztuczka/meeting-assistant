import { assert, describe, layer } from "@effect/vitest";
import { MeetingStore } from "@meeting-assistant/core/meetings";
import type { SentBot } from "@meeting-assistant/core/meetings";
import { LeaveRules } from "@meeting-assistant/core/organization";
import { TranscriptStore } from "@meeting-assistant/core/transcripts";
import type { NewTranscript } from "@meeting-assistant/core/transcripts";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { BotSessionId, MeetingId, MeetingLink } from "@meeting-assistant/domain/meetings/meeting";
import { Segment } from "@meeting-assistant/domain/transcripts/transcript";
import { Array, DateTime, Duration, Effect, Exit, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

import { MeetingRepositoryLayer } from "./meeting.repository.ts";
import { PgTestLayer } from "./testing/pg-test.ts";
import { TranscriptRepositoryLayer } from "./transcript.repository.ts";

const alice = UserId.make("user-alice");

const sentAt = DateTime.makeUnsafe("2026-12-04T09:55:00.000Z");

let nextLinkNumber = 1;

const freshLink = () => MeetingLink.make(`https://teams.microsoft.com/meet/${nextLinkNumber++}`);

const sendBot = (link: MeetingLink, at: DateTime.Utc = sentAt) =>
  Effect.gen(function* () {
    const meetings = yield* MeetingStore;

    return yield* meetings.sendAdHoc({
      ownerId: alice,
      link,
      platform: "teams",
      sentAt: at,
      reuseSince: DateTime.subtract(at, { minutes: 60 }),
      notetakerName: "Alice Notetaker",
      chatMessage: "Recording a transcript for Alice",
      rules: {
        lobbyTimeout: Duration.minutes(30),
        leaveRules: new LeaveRules({
          aloneLimit: Duration.minutes(2),
          recordLimit: Duration.hours(4),
        }),
      },
    });
  });

const sentBotSession = Effect.suspend(() => sendBot(freshLink()));

const seedUsers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    insert into "users" ("id", "name", "email", "emailVerified")
    values ('user-alice', 'Alice', 'alice@example.com', true)
  `;
});

const segment = (speaker: string, startMs: number, endMs: number, text: string) =>
  new Segment({ speaker, startMs, endMs, text });

const transcript = (
  sent: Pick<SentBot, "meetingId" | "botSessionId">,
  overrides: Partial<NewTranscript> = {},
): NewTranscript => ({
  meetingId: sent.meetingId,
  botSessionId: sent.botSessionId,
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

const TranscriptStoreOnPostgres = Layer.mergeAll(
  TranscriptRepositoryLayer,
  MeetingRepositoryLayer,
).pipe(Layer.provideMerge(Layer.effectDiscard(seedUsers).pipe(Layer.provideMerge(PgTestLayer))));

describe("TranscriptStore on Postgres", () => {
  layer(TranscriptStoreOnPostgres, { excludeTestServices: true })((it) => {
    it.effect("stores a Transcript and reads it back with its Segments in order", () =>
      Effect.gen(function* () {
        const store = yield* TranscriptStore;
        const sent = yield* sentBotSession;

        const id = yield* store.replace(transcript(sent));
        const found = yield* latestFor(sent.meetingId);

        assert.strictEqual(found.id, id);
        assert.strictEqual(found.botSessionId, sent.botSessionId);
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
        const sent = yield* sentBotSession;

        yield* store.replace(transcript(sent));
        yield* store.replace(
          transcript(sent, {
            speakers: ["Alice"],
            segments: [segment("Alice", 500, 2_000, "Again.")],
            createdAt: DateTime.makeUnsafe("2026-12-04T12:00:00.000Z"),
          }),
        );

        const found = yield* latestFor(sent.meetingId);

        assert.deepStrictEqual(yield* countFor(sent.botSessionId), {
          transcripts: 1,
          segments: 1,
        });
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
        const racing = yield* sentBotSession;

        yield* Effect.all(
          Array.makeBy(4, (index) =>
            store.replace(
              transcript(racing, {
                segments: [segment("Alice", index, index + 1, `run ${index}`)],
              }),
            ),
          ),
          { concurrency: "unbounded" },
        );

        assert.deepStrictEqual(yield* countFor(racing.botSessionId), {
          transcripts: 1,
          segments: 1,
        });
      }),
    );

    it.effect("finds the newest Transcript of a Meeting", () =>
      Effect.gen(function* () {
        const store = yield* TranscriptStore;
        const meetings = yield* MeetingStore;
        const link = freshLink();
        const first = yield* sendBot(link);

        yield* meetings.commitChange(first.botSessionId, 0, {
          state: "cancelled",
          reason: "cancelled_by_owner",
          detail: Option.none(),
        });

        const second = yield* sendBot(link, DateTime.add(sentAt, { minutes: 10 }));

        yield* store.replace(
          transcript(first, { createdAt: DateTime.makeUnsafe("2026-12-04T11:00:00.000Z") }),
        );
        yield* store.replace(
          transcript(second, { createdAt: DateTime.makeUnsafe("2026-12-04T13:00:00.000Z") }),
        );

        assert.strictEqual(second.meetingId, first.meetingId);
        assert.strictEqual((yield* latestFor(first.meetingId)).botSessionId, second.botSessionId);
      }),
    );

    it.effect("finds nothing for a Meeting without a Transcript", () =>
      Effect.gen(function* () {
        const store = yield* TranscriptStore;
        const sent = yield* sentBotSession;

        const found = yield* store.findLatestForMeeting(sent.meetingId);

        assert.isTrue(Option.isNone(found));
      }),
    );

    it.effect("stores a Transcript with no Segments", () =>
      Effect.gen(function* () {
        const store = yield* TranscriptStore;
        const silent = yield* sentBotSession;

        yield* store.replace(transcript(silent, { speakers: [], segments: [] }));

        assert.deepStrictEqual((yield* latestFor(silent.meetingId)).segments, []);
      }),
    );

    it.effect("stores the Segments of a four-hour meeting", () =>
      Effect.gen(function* () {
        const store = yield* TranscriptStore;
        const long = yield* sentBotSession;

        const segments = Array.makeBy(5_000, (index) =>
          segment(
            index % 2 === 0 ? "Alice" : "Bob",
            index * 2_880,
            index * 2_880 + 2_000,
            `line ${index}`,
          ),
        );

        yield* store.replace(transcript(long, { segments }));

        const found = yield* latestFor(long.meetingId);
        assert.strictEqual(found.segments.length, 5_000);
        assert.deepStrictEqual(plain(found.segments.slice(4_998)), plain(segments.slice(4_998)));
      }),
    );

    it.effect("refuses a Transcript for a Bot Session that does not exist", () =>
      Effect.gen(function* () {
        const store = yield* TranscriptStore;
        const sent = yield* sentBotSession;

        const refused = yield* Effect.exit(
          store.replace(
            transcript(sent, {
              botSessionId: BotSessionId.make("00000000-0000-4000-8000-000000000000"),
            }),
          ),
        );

        assert.isTrue(Exit.isFailure(refused));
      }),
    );

    it.effect("deletes a Meeting's Transcripts and Segments with the Meeting", () =>
      Effect.gen(function* () {
        const store = yield* TranscriptStore;
        const sql = yield* SqlClient.SqlClient;
        const sent = yield* sentBotSession;

        yield* store.replace(transcript(sent));
        yield* sql`delete from "meetings" where "id" = ${sent.meetingId}`;

        assert.deepStrictEqual(yield* countFor(sent.botSessionId), {
          transcripts: 0,
          segments: 0,
        });
        assert.isTrue(Option.isNone(yield* store.findLatestForMeeting(sent.meetingId)));
      }),
    );
  });
});

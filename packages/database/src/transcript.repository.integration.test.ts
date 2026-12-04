import { assert, describe, layer } from "@effect/vitest";
import { MeetingStore } from "@meeting-assistant/core/meetings";
import type { SentBot } from "@meeting-assistant/core/meetings";
import { LeaveRules } from "@meeting-assistant/core/organization";
import { TranscriptStore } from "@meeting-assistant/core/transcripts";
import type { NewTranscript, SegmentSearch } from "@meeting-assistant/core/transcripts";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { BotSessionId, MeetingId, MeetingLink } from "@meeting-assistant/domain/meetings/meeting";
import { SearchQuery, Segment } from "@meeting-assistant/domain/transcripts/transcript";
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

const searchIn = (
  meetingIds: ReadonlyArray<MeetingId>,
  query: string,
  options: Partial<Omit<SegmentSearch, "meetingIds" | "query">> = {},
) =>
  Effect.flatMap(TranscriptStore, (store) =>
    store.search({
      meetingIds,
      query: SearchQuery.make(query),
      from: Option.none(),
      to: Option.none(),
      speaker: Option.none(),
      limit: 20,
      ...options,
    }),
  );

const transcribed = (segments: ReadonlyArray<Segment>, recordingStartedAt?: string) =>
  Effect.gen(function* () {
    const store = yield* TranscriptStore;
    const sent = yield* sentBotSession;

    yield* store.replace(
      transcript(sent, {
        segments,
        ...(recordingStartedAt === undefined
          ? undefined
          : { recordingStartedAt: DateTime.makeUnsafe(recordingStartedAt) }),
      }),
    );

    return sent.meetingId;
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

    it.effect("finds a Polish word whatever its letter case and diacritics", () =>
      Effect.gen(function* () {
        const meetingId = yield* transcribed([
          segment("Ana", 0, 5_000, "Spotkanie z klientem przenosimy do Łodzi."),
          segment("Ben", 6_000, 9_000, "Zażółć gęślą jaźń."),
          segment("Ana", 10_000, 12_000, "Nic ciekawego."),
        ]);

        const speakersFor = (query: string) =>
          Effect.map(searchIn([meetingId], query), (found) => found.map((match) => match.speaker));

        assert.deepStrictEqual(yield* speakersFor("spotkanie"), ["Ana"]);
        assert.deepStrictEqual(yield* speakersFor("SPOTKANIE"), ["Ana"]);
        assert.deepStrictEqual(yield* speakersFor("lodzi"), ["Ana"]);
        assert.deepStrictEqual(yield* speakersFor("zazolc"), ["Ben"]);
        assert.deepStrictEqual(yield* speakersFor("ZAŻÓŁĆ"), ["Ben"]);
        assert.deepStrictEqual(yield* speakersFor("zażółć jazn"), ["Ben"]);
        assert.deepStrictEqual(yield* speakersFor("spotkania"), []);
      }),
    );

    it.effect("returns when each Segment was said and a snippet with the words marked", () =>
      Effect.gen(function* () {
        const meetingId = yield* transcribed(
          [segment("Ana", 90_500, 95_000, "Umowa z firmą Acme jest gotowa do podpisu.")],
          "2026-11-20T09:00:00.000Z",
        );

        const [found] = yield* searchIn([meetingId], "acme umowa");

        assert.strictEqual(found?.meetingId, meetingId);
        assert.strictEqual(found?.startMs, 90_500);
        assert.strictEqual(
          found === undefined ? undefined : DateTime.formatIso(found.at),
          "2026-11-20T09:01:30.500Z",
        );
        assert.strictEqual(found?.snippet, "**Umowa** z firmą **Acme** jest gotowa do podpisu");
      }),
    );

    it.effect("cuts a long Segment down to the words around the match", () =>
      Effect.gen(function* () {
        const filler = Array.makeBy(60, (index) => `słowo${index}`).join(" ");

        const meetingId = yield* transcribed([
          segment("Ana", 0, 120_000, `${filler} klauzula poufności ${filler}`),
        ]);

        const [found] = yield* searchIn([meetingId], "klauzula");
        const words = found?.snippet.split(" ") ?? [];

        assert.include(found?.snippet, "**klauzula** poufności");
        assert.isAtMost(words.length, 25);
      }),
    );

    it.effect("searches only the Meetings it is given", () =>
      Effect.gen(function* () {
        const readable = yield* transcribed([segment("Ana", 0, 1_000, "Budżet na przyszły rok.")]);
        const unreadable = yield* transcribed([segment("Ben", 0, 1_000, "Budżet działu.")]);

        const found = yield* searchIn([readable], "budzet");

        assert.deepStrictEqual(
          found.map((match) => match.meetingId),
          [readable],
        );
        assert.notStrictEqual(readable, unreadable);
        assert.deepStrictEqual(yield* searchIn([], "budzet"), []);
      }),
    );

    it.effect("searches only the newest Transcript of a Meeting", () =>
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
          transcript(first, {
            segments: [segment("Ana", 0, 1_000, "Pierwsza wersja harmonogramu.")],
            createdAt: DateTime.makeUnsafe("2026-12-04T11:00:00.000Z"),
          }),
        );
        yield* store.replace(
          transcript(second, {
            segments: [segment("Ana", 0, 1_000, "Druga wersja harmonogramu.")],
            createdAt: DateTime.makeUnsafe("2026-12-04T13:00:00.000Z"),
          }),
        );

        const found = yield* searchIn([first.meetingId], "harmonogramu");

        assert.deepStrictEqual(
          found.map((match) => match.snippet),
          ["Druga wersja **harmonogramu**"],
        );
      }),
    );

    it.effect("returns the newest Segments first, up to the limit", () =>
      Effect.gen(function* () {
        const older = yield* transcribed(
          [
            segment("Ana", 0, 1_000, "Ryzyko numer jeden."),
            segment("Ben", 60_000, 61_000, "Ryzyko numer dwa."),
          ],
          "2026-11-02T10:00:00.000Z",
        );

        const newer = yield* transcribed(
          [segment("Ana", 0, 1_000, "Ryzyko numer trzy.")],
          "2026-11-03T10:00:00.000Z",
        );

        const all = yield* searchIn([older, newer], "ryzyko");
        const two = yield* searchIn([older, newer], "ryzyko", { limit: 2 });

        assert.deepStrictEqual(
          all.map((match) => match.snippet),
          ["**Ryzyko** numer trzy", "**Ryzyko** numer dwa", "**Ryzyko** numer jeden"],
        );
        assert.deepStrictEqual(
          two.map((match) => match.snippet),
          ["**Ryzyko** numer trzy", "**Ryzyko** numer dwa"],
        );
      }),
    );

    it.effect("keeps to the time range, from inclusive and to exclusive", () =>
      Effect.gen(function* () {
        const meetingId = yield* transcribed(
          [
            segment("Ana", 0, 1_000, "Faktura pierwsza."),
            segment("Ana", 60_000, 61_000, "Faktura druga."),
            segment("Ana", 120_000, 121_000, "Faktura trzecia."),
          ],
          "2026-11-10T10:00:00.000Z",
        );

        const found = yield* searchIn([meetingId], "faktura", {
          from: Option.some(DateTime.makeUnsafe("2026-11-10T10:01:00.000Z")),
          to: Option.some(DateTime.makeUnsafe("2026-11-10T10:02:00.000Z")),
        });

        assert.deepStrictEqual(
          found.map((match) => match.snippet),
          ["**Faktura** druga"],
        );
      }),
    );

    it.effect("keeps to a Speaker named in any case, with or without diacritics", () =>
      Effect.gen(function* () {
        const meetingId = yield* transcribed([
          segment("Łukasz Żak", 0, 1_000, "Wdrożenie w piątek."),
          segment("Ana Nowak", 2_000, 3_000, "Wdrożenie przesuwamy."),
        ]);

        const speakersFor = (speaker: string) =>
          Effect.map(
            searchIn([meetingId], "wdrozenie", { speaker: Option.some(speaker) }),
            (found) => found.map((match) => match.speaker),
          );

        assert.deepStrictEqual(yield* speakersFor("lukasz"), ["Łukasz Żak"]);
        assert.deepStrictEqual(yield* speakersFor("ŻAK"), ["Łukasz Żak"]);
        assert.deepStrictEqual(yield* speakersFor("ana nowak"), ["Ana Nowak"]);
        assert.deepStrictEqual(yield* speakersFor("Cy"), []);
      }),
    );
  });
});

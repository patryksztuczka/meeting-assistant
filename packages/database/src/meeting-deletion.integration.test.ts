import { assert, describe, layer } from "@effect/vitest";
import { ICalUId } from "@meeting-assistant/core/calendar";
import { CalendarPlan, MeetingStore } from "@meeting-assistant/core/meetings";
import type { SentBot } from "@meeting-assistant/core/meetings";
import { LeaveRules } from "@meeting-assistant/core/organization";
import { TranscriptStore } from "@meeting-assistant/core/transcripts";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { MeetingLink } from "@meeting-assistant/domain/meetings/meeting";
import type { MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import { Segment } from "@meeting-assistant/domain/transcripts/transcript";
import { DateTime, Duration, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

import { MeetingRepositoryLayer } from "./meeting.repository.ts";
import { PgTestLayer } from "./testing/pg-test.ts";
import { TranscriptRepositoryLayer } from "./transcript.repository.ts";

const alice = UserId.make("user-alice");

const bob = UserId.make("user-bob");

const at = (iso: string) => DateTime.makeUnsafe(iso);

const rules = {
  lobbyTimeout: Duration.minutes(30),
  leaveRules: new LeaveRules({ aloneLimit: Duration.minutes(2), recordLimit: Duration.hours(4) }),
};

let nextNumber = 1;

const freshLink = () => MeetingLink.make(`https://teams.microsoft.com/meet/${nextNumber++}`);

const sendBot = (sentAt: DateTime.Utc, link: MeetingLink = freshLink()) =>
  Effect.flatMap(MeetingStore, (store) =>
    store.sendAdHoc({
      ownerId: alice,
      link,
      platform: "teams",
      sentAt,
      reuseSince: DateTime.subtract(sentAt, { minutes: 60 }),
      notetakerName: "Alice Notetaker",
      chatMessage: "Recording a transcript for Alice",
      rules,
    }),
  );

const finish = (sent: SentBot, endedAt: DateTime.Utc) =>
  Effect.flatMap(MeetingStore, (store) =>
    store.commitChange(sent.botSessionId, 0, {
      state: "not_admitted",
      reason: "lobby_timeout",
      detail: Option.none(),
      endedAt,
    }),
  );

const endedAdHoc = (endedAt: DateTime.Utc) =>
  Effect.gen(function* () {
    const sent = yield* sendBot(DateTime.subtract(endedAt, { minutes: 30 }));

    yield* finish(sent, endedAt);

    return sent;
  });

const calendarMeeting = (endsAt: DateTime.Utc) =>
  Effect.gen(function* () {
    const store = yield* MeetingStore;
    const startsAt = DateTime.subtract(endsAt, { minutes: 30 });

    const applied = yield* store.applyCalendarPlan({
      iCalUId: ICalUId.make(`040000008200E00074C5B7101A82E008-deletion-${nextNumber++}`),
      expectedVersion: Option.none(),
      basis: { calendarRevision: 1, organizationVersion: 1 },
      plan: CalendarPlan.cases.CalendarMeeting.make({
        startsAt,
        endsAt,
        link: freshLink(),
        platform: "teams",
        title: Option.some("Roadmap review"),
        occurrence: false,
        organizer: Option.none(),
        ownerId: alice,
        notetakerName: "Alice Notetaker",
        chatMessage: "Recording a transcript for Alice",
        attendees: [{ userId: bob, role: "attendee", response: "accepted" }],
        standing: "skipped",
      }),
      startsAt: Option.some(startsAt),
      newBotSession: Option.none(),
      at: startsAt,
    });

    return applied === "stale"
      ? yield* Effect.die("a first plan was stale")
      : yield* Effect.fromOption(applied.meetingId).pipe(Effect.orDie);
  });

const transcribe = (sent: SentBot) =>
  Effect.flatMap(TranscriptStore, (transcripts) =>
    transcripts.replace({
      meetingId: sent.meetingId,
      botSessionId: sent.botSessionId,
      recordingStartedAt: at("2026-01-05T10:00:00.000Z"),
      speakers: ["Alice"],
      segments: [new Segment({ speaker: "Alice", startMs: 0, endMs: 1_000, text: "Hello." })],
      createdAt: at("2026-01-05T11:00:00.000Z"),
    }),
  );

const Counts = Schema.Struct({
  meetings: Schema.Int,
  botSessions: Schema.Int,
  history: Schema.Int,
  shares: Schema.Int,
  transcripts: Schema.Int,
  segments: Schema.Int,
});

const countsOf = (meetingId: MeetingId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    return yield* SqlSchema.findOne({
      Request: Schema.String,
      Result: Counts,
      execute: (id) => sql`
        select
          (select count(*)::int from "meetings" where "id" = ${id}) as "meetings",
          (select count(*)::int from "bot_sessions" where "meetingId" = ${id}) as "botSessions",
          (select count(*)::int from "bot_session_history_entries" "h"
             join "bot_sessions" "b" on "b"."id" = "h"."botSessionId" where "b"."meetingId" = ${id}) as "history",
          (select count(*)::int from "meeting_shares" where "meetingId" = ${id}) as "shares",
          (select count(*)::int from "transcripts" where "meetingId" = ${id}) as "transcripts",
          (select count(*)::int from "transcript_segments" "s"
             join "transcripts" "t" on "t"."id" = "s"."transcriptId" where "t"."meetingId" = ${id}) as "segments"
      `,
    })(meetingId);
  });

const seedUsers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    insert into "users" ("id", "name", "email", "emailVerified")
    values ('user-alice', 'Alice', 'alice@example.com', true),
           ('user-bob', 'Bob', 'bob@example.com', true)
  `;
});

const StoresOnPostgres = Layer.mergeAll(MeetingRepositoryLayer, TranscriptRepositoryLayer).pipe(
  Layer.provideMerge(Layer.effectDiscard(seedUsers).pipe(Layer.provideMerge(PgTestLayer))),
);

describe("Deleting Meetings on Postgres", () => {
  layer(StoresOnPostgres, { excludeTestServices: true })((it) => {
    it.effect("finds what to delete of a Meeting whoever asks, with every Bot Session", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const link = freshLink();
        const first = yield* sendBot(at("2026-01-05T09:00:00.000Z"), link);

        yield* finish(first, at("2026-01-05T09:30:00.000Z"));

        const second = yield* sendBot(at("2026-01-05T09:40:00.000Z"), link);
        const target = Option.getOrThrow(yield* store.findDeletionTarget(first.meetingId));

        assert.strictEqual(second.meetingId, first.meetingId);
        assert.strictEqual(target.ownerId, alice);
        assert.isTrue(Option.isNone(target.endsAt));
        assert.deepStrictEqual(
          target.botSessions.map((session) => [session.id, session.state]),
          [
            [first.botSessionId, "not_admitted"],
            [second.botSessionId, "scheduled"],
          ],
        );
      }),
    );

    it.effect(
      "lists Meetings that ended before the cutoff by their end, or their last Bot Session's",
      () =>
        Effect.gen(function* () {
          const store = yield* MeetingStore;
          const oldCalendar = yield* calendarMeeting(at("2025-01-10T10:30:00.000Z"));
          const newCalendar = yield* calendarMeeting(at("2025-03-10T10:30:00.000Z"));
          const oldAdHoc = yield* endedAdHoc(at("2025-01-20T10:00:00.000Z"));
          const newAdHoc = yield* endedAdHoc(at("2025-03-20T10:00:00.000Z"));
          const attended = yield* sendBot(at("2025-01-05T10:00:00.000Z"));

          const expired = yield* store.findEndedBefore(at("2025-02-01T00:00:00.000Z"), 100);
          const firstOnly = yield* store.findEndedBefore(at("2025-02-01T00:00:00.000Z"), 1);
          const ids = expired.map((target) => target.meetingId);

          assert.includeMembers(ids, [oldCalendar, oldAdHoc.meetingId]);
          assert.notInclude(ids, newCalendar);
          assert.notInclude(ids, newAdHoc.meetingId);
          assert.notInclude(ids, attended.meetingId);
          assert.strictEqual(firstOnly.length, 1);
        }),
    );

    it.effect("removes a Meeting with its Bot Sessions, history, Shares and Transcript", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const sent = yield* endedAdHoc(at("2026-01-05T10:30:00.000Z"));

        yield* store.share({
          meetingId: sent.meetingId,
          memberId: bob,
          sharedBy: alice,
          at: at("2026-01-05T12:00:00.000Z"),
        });
        yield* transcribe(sent);

        const before = yield* countsOf(sent.meetingId);
        const first = yield* store.removeMeeting(sent.meetingId);
        const again = yield* store.removeMeeting(sent.meetingId);

        assert.deepStrictEqual(before, {
          meetings: 1,
          botSessions: 1,
          history: 2,
          shares: 1,
          transcripts: 1,
          segments: 1,
        });
        assert.deepStrictEqual([first, again], ["removed", "removed"]);
        assert.deepStrictEqual(yield* countsOf(sent.meetingId), {
          meetings: 0,
          botSessions: 0,
          history: 0,
          shares: 0,
          transcripts: 0,
          segments: 0,
        });
        assert.isTrue(Option.isNone(yield* store.findDeletionTarget(sent.meetingId)));
      }),
    );

    it.effect("keeps a Meeting whose Notetaker is still attending it", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const sent = yield* sendBot(at("2026-01-06T10:00:00.000Z"));

        assert.strictEqual(yield* store.removeMeeting(sent.meetingId), "attended");
        assert.strictEqual((yield* countsOf(sent.meetingId)).meetings, 1);
      }),
    );

    it.effect(
      "deletes a Meeting's Transcripts and Segments, and finds nothing the second time",
      () =>
        Effect.gen(function* () {
          const transcripts = yield* TranscriptStore;
          const sent = yield* endedAdHoc(at("2026-01-07T10:30:00.000Z"));

          yield* transcribe(sent);
          yield* transcripts.deleteForMeeting(sent.meetingId);
          yield* transcripts.deleteForMeeting(sent.meetingId);

          const counts = yield* countsOf(sent.meetingId);

          assert.deepStrictEqual([counts.meetings, counts.transcripts, counts.segments], [1, 0, 0]);
          assert.isTrue(Option.isNone(yield* transcripts.findLatestForMeeting(sent.meetingId)));
        }),
    );
  });
});

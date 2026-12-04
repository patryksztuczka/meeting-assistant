import { assert, describe, layer } from "@effect/vitest";
import { ICalUId } from "@meeting-assistant/core/calendar";
import { CalendarPlan, MeetingStore } from "@meeting-assistant/core/meetings";
import type {
  AdHocSend,
  CalendarPlanWrite,
  MeetingStoreApi,
  PlanApplied,
} from "@meeting-assistant/core/meetings";
import { LeaveRules } from "@meeting-assistant/core/organization";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { BotSessionId, MeetingLink } from "@meeting-assistant/domain/meetings/meeting";
import type { MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import {
  Array as Arr,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Order,
  Schema,
} from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

import { MeetingRepositoryLayer } from "./meeting.repository.ts";
import { PgTestLayer } from "./testing/pg-test.ts";

const alice = UserId.make("user-alice");

const bob = UserId.make("user-bob");

const carol = UserId.make("user-carol");

const dave = UserId.make("user-dave");

const missingBotSessionId = BotSessionId.make("00000000-0000-4000-8000-000000000000");

const rules = {
  lobbyTimeout: Duration.minutes(30),
  leaveRules: new LeaveRules({
    aloneLimit: Duration.minutes(2),
    recordLimit: Duration.hours(4),
  }),
};

const SENDERS = 8;

let nextLinkNumber = 1000;

const freshLink = () => MeetingLink.make(`https://teams.microsoft.com/meet/${nextLinkNumber++}`);

const at = (iso: string) => DateTime.makeUnsafe(iso);

const adHoc = (overrides: Partial<AdHocSend> & Pick<AdHocSend, "link" | "sentAt">): AdHocSend => ({
  ownerId: alice,
  platform: "teams",
  reuseSince: DateTime.subtract(overrides.sentAt, { minutes: 60 }),
  notetakerName: "Alice Notetaker",
  chatMessage: "Recording a transcript for Alice",
  rules,
  ...overrides,
});

type PlannedMeeting = Extract<CalendarPlan, { readonly _tag: "CalendarMeeting" }>;

let nextEventNumber = 1;

const freshICalUId = () => ICalUId.make(`040000008200E00074C5B7101A82E008-${nextEventNumber++}`);

const planned = (
  link: MeetingLink,
  overrides: Partial<Omit<PlannedMeeting, "_tag">> = {},
): PlannedMeeting =>
  CalendarPlan.cases.CalendarMeeting.make({
    startsAt: at("2027-03-01T10:00:00.000Z"),
    endsAt: at("2027-03-01T10:30:00.000Z"),
    link,
    platform: "teams",
    title: Option.some("Roadmap review"),
    occurrence: false,
    organizer: Option.some({ name: "Alice", address: "alice@example.com" }),
    ownerId: alice,
    notetakerName: "Alice Notetaker",
    chatMessage: "Recording a transcript for Alice",
    attendees: [
      { userId: alice, role: "organizer", response: "organizer" },
      { userId: bob, role: "attendee", response: "accepted" },
    ],
    standing: "attend",
    ...overrides,
  });

const notAMeeting = (reason: "no_copies" | "no_meeting_link" | "no_owner" | "private") =>
  CalendarPlan.cases.NotAMeeting.make({ reason });

const joinTimeOf = (plan: CalendarPlan) =>
  CalendarPlan.guards.CalendarMeeting(plan)
    ? DateTime.subtract(plan.startsAt, { minutes: 1 })
    : at("2027-01-01T00:00:00.000Z");

const planWrite = (
  iCalUId: ICalUId,
  plan: CalendarPlan,
  overrides: Partial<CalendarPlanWrite> = {},
): CalendarPlanWrite => ({
  iCalUId,
  expectedVersion: Option.none(),
  basis: { calendarRevision: 1, organizationVersion: 1 },
  plan,
  startsAt: CalendarPlan.guards.CalendarMeeting(plan) ? Option.some(plan.startsAt) : Option.none(),
  newBotSession: Option.some({ scheduledFor: joinTimeOf(plan), rules }),
  at: at("2027-02-01T08:00:00.000Z"),
  ...overrides,
});

const applied = (store: MeetingStoreApi, write: CalendarPlanWrite) =>
  Effect.filterOrElse(
    store.applyCalendarPlan(write),
    (result): result is PlanApplied => result !== "stale",
    () => Effect.die(`plan of ${write.iCalUId} was stale`),
  );

const wokenSession = (result: PlanApplied) => Option.getOrThrow(result.wake);

const plannedMeetingId = (result: PlanApplied) => Option.getOrThrow(result.meetingId);

const AttendeeRow = Schema.Struct({ userId: UserId, role: Schema.String, response: Schema.String });

const attendeesOf = (meetingId: MeetingId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const rows = yield* SqlSchema.findAll({
      Request: Schema.String,
      Result: AttendeeRow,
      execute: (id) => sql`
        select "userId", "role", "response" from "meeting_attendees"
        where "meetingId" = ${id} order by "userId"
      `,
    })(meetingId);

    return rows.map(({ userId, role, response }) => [userId, role, response]);
  });

const seedUsers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    insert into "users" ("id", "name", "email", "emailVerified")
    values ('user-alice', 'Alice', 'alice@example.com', true),
           ('user-bob', 'Bob', 'bob@example.com', true),
           ('user-carol', 'Carol', 'carol@example.com', true),
           ('user-dave', 'Dave', 'dave@example.com', true)
  `;
});

const MeetingStoreOnPostgres = MeetingRepositoryLayer.pipe(
  Layer.provideMerge(Layer.effectDiscard(seedUsers).pipe(Layer.provideMerge(PgTestLayer))),
);

describe("MeetingStore on Postgres", () => {
  layer(MeetingStoreOnPostgres, { excludeTestServices: true })((it) => {
    it.effect("creates an Ad-hoc Meeting with a scheduled Bot Session and its first entry", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const link = freshLink();
        const sentAt = at("2026-12-01T09:00:00.000Z");

        const sent = yield* store.sendAdHoc(adHoc({ link, sentAt }));
        const meeting = yield* store.findMeeting(alice, sent.meetingId);

        assert.isTrue(sent.created);
        assert.isTrue(Option.isSome(meeting));
        const found = Option.getOrThrow(meeting);
        assert.strictEqual(found.ownerId, alice);
        assert.strictEqual(found.link, link);
        assert.strictEqual(found.platform, "teams");
        assert.isTrue(DateTime.Equivalence(found.startsAt, sentAt));
        assert.isTrue(Option.isNone(found.endsAt));
        assert.deepStrictEqual(
          found.botSessions.map((session) => [session.id, session.state, session.version]),
          [[sent.botSessionId, "scheduled", 0]],
        );
        assert.deepStrictEqual(
          found.botSessions[0]?.history.map((entry) => [
            entry.version,
            DateTime.formatIso(entry.at),
            entry.state,
            entry.reason,
          ]),
          [[0, "2026-12-01T09:00:00.000Z", "scheduled", "sent"]],
        );
      }),
    );

    it.effect("finds an Ad-hoc Meeting only for its Owner until it is shared", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;

        const sent = yield* store.sendAdHoc(
          adHoc({ link: freshLink(), sentAt: at("2026-12-01T10:00:00.000Z") }),
        );

        const before = yield* store.findMeeting(bob, sent.meetingId);

        const share = {
          meetingId: sent.meetingId,
          sharedBy: alice,
          at: at("2026-12-01T10:05:00.000Z"),
        };

        yield* store.share({ ...share, memberId: bob });
        yield* store.share({ ...share, memberId: bob });
        yield* store.share({ ...share, memberId: dave });

        const shared = yield* store.findMeeting(bob, sent.meetingId);
        const owners = yield* store.findMeeting(alice, sent.meetingId);

        yield* store.unshare(sent.meetingId, bob);
        yield* store.unshare(sent.meetingId, bob);

        const unshared = yield* store.findMeeting(bob, sent.meetingId);
        const stillShared = yield* store.findMeeting(dave, sent.meetingId);

        assert.isTrue(Option.isNone(before));
        assert.deepStrictEqual(
          Option.map(shared, (meeting) => meeting.id),
          Option.some(sent.meetingId),
        );
        assert.deepStrictEqual(
          Option.map(owners, (meeting) => Arr.sort(meeting.sharedWith, Order.String)),
          Option.some([bob, dave]),
        );
        assert.isTrue(Option.isNone(unshared));
        assert.deepStrictEqual(
          Option.map(stillShared, (meeting) => meeting.sharedWith),
          Option.some([dave]),
        );
      }),
    );

    it.effect("finds a calendar Meeting for every invited Member who did not decline", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;

        const meetingId = plannedMeetingId(
          yield* applied(
            store,
            planWrite(
              freshICalUId(),
              planned(freshLink(), {
                attendees: [
                  { userId: alice, role: "organizer", response: "organizer" },
                  { userId: bob, role: "attendee", response: "tentative" },
                  { userId: carol, role: "attendee", response: "declined" },
                ],
              }),
            ),
          ),
        );

        const readers = yield* Effect.forEach([alice, bob, carol, dave], (reader) =>
          Effect.map(store.findMeeting(reader, meetingId), Option.isSome),
        );

        assert.deepStrictEqual(readers, [true, true, false, false]);
      }),
    );

    it.effect("lists the Meetings a Member owns, was invited to or was given a Share of", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const startsAt = at("2027-05-03T10:00:00.000Z");

        const invited = plannedMeetingId(
          yield* applied(
            store,
            planWrite(
              freshICalUId(),
              planned(freshLink(), {
                startsAt,
                endsAt: at("2027-05-03T10:30:00.000Z"),
                attendees: [
                  { userId: alice, role: "organizer", response: "organizer" },
                  { userId: dave, role: "attendee", response: "not_responded" },
                ],
              }),
            ),
          ),
        );

        yield* applied(
          store,
          planWrite(
            freshICalUId(),
            planned(freshLink(), {
              startsAt: at("2027-05-03T11:00:00.000Z"),
              endsAt: at("2027-05-03T11:30:00.000Z"),
              attendees: [
                { userId: alice, role: "organizer", response: "organizer" },
                { userId: dave, role: "attendee", response: "declined" },
              ],
            }),
          ),
        );

        const shared = yield* store.sendAdHoc(
          adHoc({ link: freshLink(), sentAt: at("2027-05-03T12:00:00.000Z") }),
        );

        const owned = yield* store.sendAdHoc(
          adHoc({ ownerId: dave, link: freshLink(), sentAt: at("2027-05-03T13:00:00.000Z") }),
        );

        yield* store.sendAdHoc(
          adHoc({ link: freshLink(), sentAt: at("2027-05-03T14:00:00.000Z") }),
        );

        yield* store.share({
          meetingId: shared.meetingId,
          memberId: dave,
          sharedBy: alice,
          at: at("2027-05-03T12:30:00.000Z"),
        });

        const listed = yield* store.listMeetings(dave, {
          from: at("2027-05-03T00:00:00.000Z"),
          to: at("2027-05-04T00:00:00.000Z"),
        });

        assert.deepStrictEqual(
          listed.map((meeting) => meeting.id),
          [invited, shared.meetingId, owned.meetingId],
        );
      }),
    );

    it.effect("lists the readable Meetings with a Recording, newest first, with their titles", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;

        const record = (botSessionId: BotSessionId, startedAt: DateTime.Utc) =>
          store.commitChange(botSessionId, 0, {
            state: "recording",
            reason: "admitted",
            detail: Option.none(),
            recordingStartedAt: startedAt,
          });

        const invitedPlan = yield* applied(
          store,
          planWrite(
            freshICalUId(),
            planned(freshLink(), {
              startsAt: at("2027-06-01T10:00:00.000Z"),
              endsAt: at("2027-06-01T10:30:00.000Z"),
              title: Option.some("Umowa z Acme"),
            }),
          ),
        );

        const owned = yield* store.sendAdHoc(
          adHoc({ ownerId: bob, link: freshLink(), sentAt: at("2027-06-02T10:00:00.000Z") }),
        );

        const notRecorded = yield* store.sendAdHoc(
          adHoc({ ownerId: bob, link: freshLink(), sentAt: at("2027-06-03T10:00:00.000Z") }),
        );

        const unreadable = yield* store.sendAdHoc(
          adHoc({ ownerId: carol, link: freshLink(), sentAt: at("2027-06-04T10:00:00.000Z") }),
        );

        yield* record(wokenSession(invitedPlan), at("2027-06-01T10:01:00.000Z"));
        yield* record(owned.botSessionId, at("2027-06-02T10:01:00.000Z"));
        yield* record(unreadable.botSessionId, at("2027-06-04T10:01:00.000Z"));

        const ours = new Set([
          plannedMeetingId(invitedPlan),
          owned.meetingId,
          notRecorded.meetingId,
          unreadable.meetingId,
        ]);

        const listed = (yield* store.listRecordedMeetings(bob)).filter((meeting) =>
          ours.has(meeting.meetingId),
        );

        assert.deepStrictEqual(
          listed.map((meeting) => [meeting.meetingId, Option.getOrNull(meeting.title)]),
          [
            [owned.meetingId, null],
            [plannedMeetingId(invitedPlan), "Umowa z Acme"],
          ],
        );
      }),
    );

    it.effect("returns the active Bot Session when the link is sent again", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const link = freshLink();

        const first = yield* store.sendAdHoc(
          adHoc({ link, sentAt: at("2026-12-01T11:00:00.000Z") }),
        );

        const second = yield* store.sendAdHoc(
          adHoc({ link, sentAt: at("2026-12-01T11:20:00.000Z") }),
        );

        const meeting = Option.getOrThrow(yield* store.findMeeting(alice, first.meetingId));

        assert.deepStrictEqual(second, {
          meetingId: first.meetingId,
          botSessionId: first.botSessionId,
          created: false,
        });
        assert.strictEqual(meeting.botSessions.length, 1);
      }),
    );

    it.effect("gives concurrent sends of one link one Meeting and one Bot Session", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const sql = yield* SqlClient.SqlClient;
        const link = freshLink();
        const sentAt = at("2026-12-01T12:00:00.000Z");
        yield* Effect.all(
          Arr.makeBy(SENDERS, () => sql`select pg_sleep(0.05)`),
          { concurrency: "unbounded" },
        );

        const results = yield* Effect.all(
          Arr.makeBy(SENDERS, () => store.sendAdHoc(adHoc({ link, sentAt }))),
          { concurrency: "unbounded" },
        );

        assert.strictEqual(new Set(results.map((sent) => sent.meetingId)).size, 1);
        assert.strictEqual(new Set(results.map((sent) => sent.botSessionId)).size, 1);
        assert.strictEqual(results.filter((sent) => sent.created).length, 1);
      }),
    );

    it.effect("reuses a Meeting that starts up to 60 minutes either side of the send", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const link = freshLink();

        const endSession = (botSessionId: BotSessionId) =>
          store.commitChange(botSessionId, 0, {
            state: "not_admitted",
            reason: "lobby_timeout",
            detail: Option.none(),
          });

        const original = yield* store.sendAdHoc(
          adHoc({ link, sentAt: at("2026-12-02T10:00:00.000Z") }),
        );

        yield* endSession(original.botSessionId);

        const hourAfter = yield* store.sendAdHoc(
          adHoc({ link, sentAt: at("2026-12-02T11:00:00.000Z") }),
        );

        yield* endSession(hourAfter.botSessionId);

        const hourBefore = yield* store.sendAdHoc(
          adHoc({ link, sentAt: at("2026-12-02T09:00:00.000Z") }),
        );

        assert.strictEqual(hourAfter.meetingId, original.meetingId);
        assert.strictEqual(hourBefore.meetingId, original.meetingId);
      }),
    );

    it.effect("makes a new Meeting just outside the 60-minute window once the last one ended", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const lateLink = freshLink();
        const earlyLink = freshLink();

        const endSession = (botSessionId: BotSessionId) =>
          store.commitChange(botSessionId, 0, {
            state: "cancelled",
            reason: "cancelled_by_owner",
            detail: Option.none(),
          });

        const original = yield* store.sendAdHoc(
          adHoc({ link: lateLink, sentAt: at("2026-12-03T10:00:00.000Z") }),
        );

        yield* endSession(original.botSessionId);

        const tooLate = yield* store.sendAdHoc(
          adHoc({ link: lateLink, sentAt: at("2026-12-03T11:00:00.001Z") }),
        );

        const upcoming = yield* store.sendAdHoc(
          adHoc({ link: earlyLink, sentAt: at("2026-12-03T10:00:00.000Z") }),
        );

        yield* endSession(upcoming.botSessionId);

        const tooEarly = yield* store.sendAdHoc(
          adHoc({ link: earlyLink, sentAt: at("2026-12-03T08:59:59.999Z") }),
        );

        assert.notStrictEqual(tooLate.meetingId, original.meetingId);
        assert.isTrue(tooLate.created);
        assert.notStrictEqual(tooEarly.meetingId, upcoming.meetingId);
        assert.isTrue(tooEarly.created);
      }),
    );

    it.effect("reuses a Meeting a Notetaker is still attending, however long ago it started", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const link = freshLink();

        const attending = yield* store.sendAdHoc(
          adHoc({ link, sentAt: at("2026-12-09T08:00:00.000Z") }),
        );

        yield* store.commitChange(attending.botSessionId, 0, {
          state: "recording",
          reason: "admitted",
          detail: Option.none(),
        });

        const later = yield* store.sendAdHoc(
          adHoc({ link, sentAt: at("2026-12-09T10:30:00.000Z") }),
        );

        const bobs = yield* store.sendAdHoc(
          adHoc({ ownerId: bob, link, sentAt: at("2026-12-09T10:30:00.000Z") }),
        );

        assert.deepStrictEqual(later, {
          meetingId: attending.meetingId,
          botSessionId: attending.botSessionId,
          created: false,
        });
        assert.notStrictEqual(bobs.meetingId, attending.meetingId);
      }),
    );

    it.effect("makes a new Meeting once the Notetaker of an old one has left", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const link = freshLink();

        const ended = yield* store.sendAdHoc(
          adHoc({ link, sentAt: at("2026-12-10T08:00:00.000Z") }),
        );

        yield* store.commitChange(ended.botSessionId, 0, {
          state: "not_admitted",
          reason: "lobby_timeout",
          detail: Option.none(),
        });

        const later = yield* store.sendAdHoc(
          adHoc({ link, sentAt: at("2026-12-10T10:30:00.000Z") }),
        );

        assert.notStrictEqual(later.meetingId, ended.meetingId);
        assert.isTrue(later.created);
      }),
    );

    it.effect("never reuses another Owner's Meeting or another link's", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const link = freshLink();
        const sentAt = at("2026-12-04T10:00:00.000Z");

        const alices = yield* store.sendAdHoc(adHoc({ link, sentAt }));
        const bobs = yield* store.sendAdHoc(adHoc({ ownerId: bob, link, sentAt }));
        const otherLink = yield* store.sendAdHoc(adHoc({ link: freshLink(), sentAt }));

        assert.notStrictEqual(bobs.meetingId, alices.meetingId);
        assert.notStrictEqual(otherLink.meetingId, alices.meetingId);
      }),
    );

    it.effect("starts a new Bot Session in a reused Meeting once the last one ended", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const link = freshLink();

        const first = yield* store.sendAdHoc(
          adHoc({ link, sentAt: at("2026-12-05T10:00:00.000Z") }),
        );

        yield* store.commitChange(first.botSessionId, 0, {
          state: "cancelled",
          reason: "cancelled_by_owner",
          detail: Option.none(),
        });

        const second = yield* store.sendAdHoc(
          adHoc({ link, sentAt: at("2026-12-05T10:10:00.000Z") }),
        );

        const meeting = Option.getOrThrow(yield* store.findMeeting(alice, first.meetingId));

        assert.strictEqual(second.meetingId, first.meetingId);
        assert.notStrictEqual(second.botSessionId, first.botSessionId);
        assert.isTrue(second.created);
        assert.deepStrictEqual(
          meeting.botSessions.map((session) => [session.id, session.state]),
          [
            [first.botSessionId, "cancelled"],
            [second.botSessionId, "scheduled"],
          ],
        );
      }),
    );

    it.effect("refuses a second active Bot Session in one Meeting", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const sql = yield* SqlClient.SqlClient;

        const sent = yield* store.sendAdHoc(
          adHoc({ link: freshLink(), sentAt: at("2026-12-05T12:00:00.000Z") }),
        );

        const copySessionAs = (state: string) => sql`
          insert into "bot_sessions"
            ("meetingId", "state", "link", "notetakerName", "chatMessage", "rules", "scheduledFor", "createdAt")
          select "meetingId", ${state}, "link", "notetakerName", "chatMessage", "rules", "scheduledFor", "createdAt"
          from "bot_sessions" where "id" = ${sent.botSessionId}
        `;

        const secondActive = yield* Effect.exit(copySessionAs("recording"));
        yield* copySessionAs("done");
        yield* copySessionAs("failed");

        assert.isTrue(Exit.isFailure(secondActive));
      }),
    );

    it.effect("returns the calendar Bot Session that a concurrent plan scheduled first", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const sql = yield* SqlClient.SqlClient;
        const link = freshLink();
        const startsAt = at("2026-12-06T10:00:00.000Z");
        const release = yield* Deferred.make<void>();
        const inserted = yield* Deferred.make<BotSessionId>();

        const meetingId = plannedMeetingId(
          yield* applied(
            store,
            planWrite(
              freshICalUId(),
              planned(link, { startsAt, endsAt: DateTime.add(startsAt, { minutes: 30 }) }),
              { newBotSession: Option.none() },
            ),
          ),
        );

        const planInsert = Effect.gen(function* () {
          const rows = yield* SqlSchema.findAll({
            Request: Schema.String,
            Result: Schema.Struct({ id: BotSessionId }),
            execute: (id) => sql`
              insert into "bot_sessions"
                ("meetingId", "state", "link", "notetakerName", "chatMessage", "rules", "scheduledFor", "createdAt")
              values (${id}, 'scheduled', ${link}, 'Alice Notetaker', 'Recording', '{}'::jsonb,
                      ${DateTime.toDate(startsAt)}, ${DateTime.toDate(startsAt)})
              returning "id"
            `,
          })(meetingId);

          yield* Deferred.succeed(inserted, Option.getOrThrow(Arr.head(rows)).id);
          yield* Deferred.await(release);
        }).pipe(sql.withTransaction);

        const planner = yield* Effect.forkChild(planInsert);
        const calendarSession = yield* Deferred.await(inserted);

        const sender = yield* Effect.forkChild(
          store.sendAdHoc(adHoc({ link, sentAt: DateTime.subtract(startsAt, { minutes: 5 }) })),
        );

        const waitingOnLock = sql<{ readonly waiting: number }>`
          select count(*)::int as "waiting" from pg_stat_activity where "wait_event_type" = 'Lock'
        `.pipe(
          Effect.map((rows) => rows[0]?.waiting ?? 0),
          Effect.repeat({ until: (waiting) => waiting > 0 }),
        );

        yield* waitingOnLock;
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(planner);
        const sent = yield* Fiber.join(sender);

        assert.deepStrictEqual(sent, { meetingId, botSessionId: calendarSession, created: false });
      }),
    );

    it.effect("loads a Bot Session with the rules and messages it was sent with", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const link = freshLink();
        const sentAt = at("2026-12-06T10:00:00.000Z");

        const sent = yield* store.sendAdHoc(adHoc({ link, sentAt }));
        const loaded = Option.getOrThrow(yield* store.loadBotSession(sent.botSessionId));

        assert.strictEqual(loaded.id, sent.botSessionId);
        assert.strictEqual(loaded.meetingId, sent.meetingId);
        assert.strictEqual(loaded.state, "scheduled");
        assert.strictEqual(loaded.version, 0);
        assert.strictEqual(loaded.attempt, 0);
        assert.strictEqual(loaded.link, link);
        assert.strictEqual(loaded.notetakerName, "Alice Notetaker");
        assert.strictEqual(loaded.chatMessage, "Recording a transcript for Alice");
        assert.strictEqual(Duration.toMillis(loaded.rules.lobbyTimeout), 30 * 60_000);
        assert.strictEqual(Duration.toMillis(loaded.rules.leaveRules.aloneLimit), 2 * 60_000);
        assert.strictEqual(Duration.toMillis(loaded.rules.leaveRules.recordLimit), 4 * 3_600_000);
        assert.isTrue(Option.isNone(loaded.meetingEndsAt));
        assert.isTrue(DateTime.Equivalence(loaded.scheduledFor, sentAt));
        assert.isTrue(DateTime.Equivalence(loaded.createdAt, sentAt));
        assert.isTrue(Option.isNone(loaded.recordingStartedAt));
        assert.isTrue(Option.isNone(loaded.recordingEndedAt));
        assert.isTrue(Option.isNone(loaded.endedAt));
      }),
    );

    it.effect("loads nothing for an unknown Bot Session", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;

        assert.isTrue(Option.isNone(yield* store.loadBotSession(missingBotSessionId)));
      }),
    );

    it.effect("commits changes in order, each with its version, time and history entry", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;

        const sent = yield* store.sendAdHoc(
          adHoc({ link: freshLink(), sentAt: at("2026-12-07T10:00:00.000Z") }),
        );

        const admittedAt = at("2026-12-07T10:03:00.000Z");
        const before = yield* DateTime.now;

        const starting = yield* store.commitChange(sent.botSessionId, 0, {
          state: "starting",
          reason: "bot_started",
          detail: Option.some("attempt 1"),
          attempt: 1,
        });

        const attemptAfterStart = Option.getOrThrow(
          yield* store.loadBotSession(sent.botSessionId),
        ).attempt;

        const recording = yield* store.commitChange(sent.botSessionId, 1, {
          state: "recording",
          reason: "admitted",
          detail: Option.none(),
          recordingStartedAt: admittedAt,
        });

        const lost = yield* store.commitChange(sent.botSessionId, 2, {
          state: "recording",
          reason: "container_lost",
          detail: Option.some("attempt 2"),
          attempt: 2,
        });

        const after = yield* DateTime.now;
        const loaded = Option.getOrThrow(yield* store.loadBotSession(sent.botSessionId));
        const meeting = Option.getOrThrow(yield* store.findMeeting(alice, sent.meetingId));
        const history = meeting.botSessions[0]?.history ?? [];
        const commitTimes = history.slice(1).map((entry) => entry.at);

        assert.deepStrictEqual(
          [starting, recording, lost],
          ["committed", "committed", "committed"],
        );
        assert.strictEqual(loaded.state, "recording");
        assert.strictEqual(loaded.version, 3);
        assert.strictEqual(attemptAfterStart, 1);
        assert.strictEqual(loaded.attempt, 2);
        assert.deepStrictEqual(
          Option.map(loaded.recordingStartedAt, DateTime.formatIso),
          Option.some("2026-12-07T10:03:00.000Z"),
        );
        assert.deepStrictEqual(
          history.map((entry) => [
            entry.version,
            entry.state,
            entry.reason,
            Option.getOrNull(entry.detail),
          ]),
          [
            [0, "scheduled", "sent", null],
            [1, "starting", "bot_started", "attempt 1"],
            [2, "recording", "admitted", null],
            [3, "recording", "container_lost", "attempt 2"],
          ],
        );
        assert.strictEqual(
          DateTime.formatIso(history[0]?.at ?? before),
          "2026-12-07T10:00:00.000Z",
        );
        assert.deepStrictEqual(commitTimes, Arr.sort(commitTimes, DateTime.Order));
        assert.isTrue(
          commitTimes.every(
            (time) =>
              DateTime.isGreaterThanOrEqualTo(time, before) &&
              DateTime.isLessThanOrEqualTo(time, after),
          ),
        );
      }),
    );

    it.effect("sets the end times a change carries", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;

        const sent = yield* store.sendAdHoc(
          adHoc({ link: freshLink(), sentAt: at("2026-12-07T12:00:00.000Z") }),
        );

        yield* store.commitChange(sent.botSessionId, 0, {
          state: "processing",
          reason: "meeting_ended",
          detail: Option.none(),
          recordingEndedAt: at("2026-12-07T13:00:00.000Z"),
        });
        yield* store.commitChange(sent.botSessionId, 1, {
          state: "done",
          reason: "transcribed",
          detail: Option.none(),
          endedAt: at("2026-12-07T13:10:00.000Z"),
        });
        const loaded = Option.getOrThrow(yield* store.loadBotSession(sent.botSessionId));

        assert.deepStrictEqual(
          [loaded.recordingEndedAt, loaded.endedAt].map(Option.map(DateTime.formatIso)),
          [Option.some("2026-12-07T13:00:00.000Z"), Option.some("2026-12-07T13:10:00.000Z")],
        );
      }),
    );

    it.effect("refuses a change made against a moved version and writes nothing", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;

        const sent = yield* store.sendAdHoc(
          adHoc({ link: freshLink(), sentAt: at("2026-12-08T10:00:00.000Z") }),
        );

        yield* store.commitChange(sent.botSessionId, 0, {
          state: "starting",
          reason: "bot_started",
          detail: Option.none(),
        });

        const stale = yield* store.commitChange(sent.botSessionId, 0, {
          state: "cancelled",
          reason: "cancelled_by_owner",
          detail: Option.none(),
        });

        const unknown = yield* store.commitChange(missingBotSessionId, 0, {
          state: "cancelled",
          reason: "cancelled_by_owner",
          detail: Option.none(),
        });

        const meeting = Option.getOrThrow(yield* store.findMeeting(alice, sent.meetingId));

        assert.strictEqual(stale, "stale");
        assert.strictEqual(unknown, "stale");
        assert.strictEqual(meeting.botSessions[0]?.state, "starting");
        assert.strictEqual(meeting.botSessions[0]?.version, 1);
        assert.deepStrictEqual(
          meeting.botSessions[0]?.history.map((entry) => entry.reason),
          ["sent", "bot_started"],
        );
      }),
    );

    it.effect("lets one of two concurrent changes on one version win", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;

        const sent = yield* store.sendAdHoc(
          adHoc({ link: freshLink(), sentAt: at("2026-12-08T12:00:00.000Z") }),
        );

        const results = yield* Effect.all(
          [
            store.commitChange(sent.botSessionId, 0, {
              state: "starting",
              reason: "bot_started",
              detail: Option.none(),
            }),
            store.commitChange(sent.botSessionId, 0, {
              state: "cancelled",
              reason: "cancelled_by_owner",
              detail: Option.none(),
            }),
          ],
          { concurrency: "unbounded" },
        );

        const meeting = Option.getOrThrow(yield* store.findMeeting(alice, sent.meetingId));
        const session = meeting.botSessions[0];
        const winner = results[0] === "committed" ? "starting" : "cancelled";

        assert.deepStrictEqual(results.toSorted(), ["committed", "stale"]);
        assert.strictEqual(session?.version, 1);
        assert.strictEqual(session?.state, winner);
        assert.deepStrictEqual(
          session?.history.map((entry) => [entry.version, entry.state]),
          [
            [0, "scheduled"],
            [1, winner],
          ],
        );
      }),
    );

    it.effect("lists an Owner's Meetings from the range's start, up to but not at its end", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;

        const sendForCarol = (iso: string) =>
          store.sendAdHoc(adHoc({ ownerId: carol, link: freshLink(), sentAt: at(iso) }));

        yield* sendForCarol("2026-11-30T23:59:59.999Z");
        const atStart = yield* sendForCarol("2026-12-01T00:00:00.000Z");
        const inside = yield* sendForCarol("2026-12-01T12:00:00.000Z");
        yield* sendForCarol("2026-12-02T00:00:00.000Z");
        yield* store.sendAdHoc(
          adHoc({ link: freshLink(), sentAt: at("2026-12-01T06:00:00.000Z") }),
        );

        const listed = yield* store.listMeetings(carol, {
          from: at("2026-12-01T00:00:00.000Z"),
          to: at("2026-12-02T00:00:00.000Z"),
        });

        assert.deepStrictEqual(
          listed.map((meeting) => meeting.id),
          [atStart.meetingId, inside.meetingId],
        );
        assert.deepStrictEqual(
          listed.map((meeting) =>
            meeting.botSessions.map((session) => [session.state, session.history.length]),
          ),
          [[["scheduled", 1]], [["scheduled", 1]]],
        );
      }),
    );

    it.effect("finds every active Bot Session whose driver should be awake", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const now = at("2020-01-01T10:05:00.000Z");

        const send = (iso: string) =>
          store.sendAdHoc(adHoc({ link: freshLink(), sentAt: at(iso) }));

        const movedThrough = (
          states: ReadonlyArray<"starting" | "in_lobby" | "recording" | "processing" | "done">,
        ) =>
          Effect.gen(function* () {
            const sent = yield* send("2020-01-01T09:00:00.000Z");

            yield* Effect.forEach(states, (state, version) =>
              store.commitChange(sent.botSessionId, version, {
                state,
                reason: "bot_started",
                detail: Option.none(),
              }),
            );

            return sent.botSessionId;
          });

        const due = yield* send("2020-01-01T10:00:00.000Z");
        const dueNow = yield* send("2020-01-01T10:05:00.000Z");
        const notYet = yield* send("2020-01-01T10:05:00.001Z");
        const starting = yield* movedThrough(["starting"]);
        const inLobby = yield* movedThrough(["starting", "in_lobby"]);
        const recording = yield* movedThrough(["starting", "recording"]);
        const processing = yield* movedThrough(["starting", "recording", "processing"]);
        const done = yield* movedThrough(["starting", "recording", "processing", "done"]);
        const cancelled = yield* send("2020-01-01T09:30:00.000Z");
        yield* store.commitChange(cancelled.botSessionId, 0, {
          state: "cancelled",
          reason: "cancelled_by_owner",
          detail: Option.none(),
        });

        const overdue = yield* store.findOverdue(now);

        assert.includeMembers(
          [...overdue],
          [due.botSessionId, dueNow.botSessionId, starting, inLobby, recording, processing],
        );
        assert.notInclude(overdue, notYet.botSessionId);
        assert.notInclude(overdue, done);
        assert.notInclude(overdue, cancelled.botSessionId);
      }),
    );

    it.effect(
      "plans a new calendar Meeting with its Attendees and a Bot Session that follows it",
      () =>
        Effect.gen(function* () {
          const store = yield* MeetingStore;
          const iCalUId = freshICalUId();
          const link = freshLink();
          const plan = planned(link);

          const result = yield* applied(
            store,
            planWrite(iCalUId, plan, { basis: { calendarRevision: 3, organizationVersion: 7 } }),
          );

          const meetingId = plannedMeetingId(result);
          const botSessionId = wokenSession(result);
          const meeting = Option.getOrThrow(yield* store.findMeeting(alice, meetingId));
          const state = Option.getOrThrow(yield* store.loadCalendarPlan(iCalUId));
          const stored = Option.getOrThrow(state.meeting);
          const session = Option.getOrThrow(yield* store.loadBotSession(botSessionId));
          const target = Option.getOrThrow(session.target);

          assert.deepStrictEqual(
            Option.map(meeting.calendar, (calendar) => [
              calendar.iCalUId,
              Option.getOrNull(calendar.title),
              calendar.standing,
            ]),
            Option.some([iCalUId, "Roadmap review", "attend"]),
          );
          assert.strictEqual(meeting.link, link);
          assert.deepStrictEqual(
            Option.map(meeting.endsAt, DateTime.formatIso),
            Option.some("2027-03-01T10:30:00.000Z"),
          );
          assert.deepStrictEqual(
            meeting.botSessions.map((found) => [
              found.id,
              found.state,
              found.history.map((entry) => entry.reason),
            ]),
            [[botSessionId, "scheduled", ["calendar_scheduled"]]],
          );
          assert.strictEqual(state.version, 1);
          assert.deepStrictEqual(state.basis, { calendarRevision: 3, organizationVersion: 7 });
          assert.strictEqual(stored.meetingId, meetingId);
          assert.strictEqual(stored.ownerId, alice);
          assert.strictEqual(DateTime.formatIso(stored.startsAt), "2027-03-01T10:00:00.000Z");
          assert.strictEqual(DateTime.formatIso(stored.endsAt), "2027-03-01T10:30:00.000Z");
          assert.strictEqual(stored.link, link);
          assert.strictEqual(stored.standing, "attend");
          assert.strictEqual(stored.notetakerName, "Alice Notetaker");
          assert.strictEqual(stored.chatMessage, "Recording a transcript for Alice");
          assert.deepStrictEqual(
            Option.map(
              stored.latestBotSession,
              ({ id, state: current, reason, recordingStartedAt }) => [
                id,
                current,
                reason,
                Option.isNone(recordingStartedAt),
              ],
            ),
            Option.some([botSessionId, "scheduled", "calendar_scheduled", true]),
          );
          assert.strictEqual(DateTime.formatIso(session.scheduledFor), "2027-03-01T09:59:00.000Z");
          assert.strictEqual(session.notetakerName, "Alice Notetaker");
          assert.strictEqual(target.iCalUId, iCalUId);
          assert.strictEqual(DateTime.formatIso(target.startsAt), "2027-03-01T10:00:00.000Z");
          assert.strictEqual(target.link, link);
          assert.strictEqual(target.notetakerName, "Alice Notetaker");
          assert.strictEqual(target.chatMessage, "Recording a transcript for Alice");
          assert.strictEqual(target.standing, "attend");
          assert.deepStrictEqual(yield* attendeesOf(meetingId), [
            [alice, "organizer", "organizer"],
            [bob, "attendee", "accepted"],
          ]);
        }),
    );

    it.effect("records a plan that makes no Meeting", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const iCalUId = freshICalUId();

        const result = yield* applied(
          store,
          planWrite(iCalUId, notAMeeting("no_meeting_link"), { newBotSession: Option.none() }),
        );

        const state = Option.getOrThrow(yield* store.loadCalendarPlan(iCalUId));

        assert.isTrue(Option.isNone(result.meetingId));
        assert.isTrue(Option.isNone(result.wake));
        assert.strictEqual(state.version, 1);
        assert.isTrue(Option.isNone(state.meeting));
        assert.isTrue(Option.isNone(yield* store.loadCalendarPlan(freshICalUId())));
      }),
    );

    it.effect("lets one of two concurrent first plans of an iCalUId win", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const iCalUId = freshICalUId();
        const link = freshLink();

        const results = yield* Effect.all(
          [
            store.applyCalendarPlan(planWrite(iCalUId, planned(link))),
            store.applyCalendarPlan(
              planWrite(iCalUId, planned(link, { startsAt: at("2027-03-01T11:00:00.000Z") })),
            ),
          ],
          { concurrency: "unbounded" },
        );

        const winner = Option.getOrThrow(Arr.findFirst(results, (result) => result !== "stale"));

        const state = Option.getOrThrow(yield* store.loadCalendarPlan(iCalUId));

        const meeting = Option.getOrThrow(
          yield* store.findMeeting(alice, plannedMeetingId(winner)),
        );

        assert.strictEqual(results.filter((result) => result === "stale").length, 1);
        assert.strictEqual(state.version, 1);
        assert.strictEqual(meeting.botSessions.length, 1);
      }),
    );

    it.effect("writes nothing for a plan made against a version that moved", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const iCalUId = freshICalUId();
        const link = freshLink();

        const first = yield* applied(store, planWrite(iCalUId, planned(link)));

        yield* applied(
          store,
          planWrite(iCalUId, planned(link, { startsAt: at("2027-03-01T11:00:00.000Z") }), {
            expectedVersion: Option.some(1),
            newBotSession: Option.none(),
          }),
        );

        const late = yield* store.applyCalendarPlan(
          planWrite(iCalUId, planned(link, { startsAt: at("2027-03-01T12:00:00.000Z") }), {
            expectedVersion: Option.some(1),
            newBotSession: Option.none(),
          }),
        );

        const unplanned = yield* store.applyCalendarPlan(
          planWrite(freshICalUId(), planned(freshLink()), { expectedVersion: Option.some(1) }),
        );

        const state = Option.getOrThrow(yield* store.loadCalendarPlan(iCalUId));
        const stored = Option.getOrThrow(state.meeting);

        assert.strictEqual(late, "stale");
        assert.strictEqual(unplanned, "stale");
        assert.strictEqual(state.version, 2);
        assert.strictEqual(stored.meetingId, plannedMeetingId(first));
        assert.strictEqual(DateTime.formatIso(stored.startsAt), "2027-03-01T11:00:00.000Z");
      }),
    );

    it.effect("moves a planned Meeting and wakes its active Bot Session", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const iCalUId = freshICalUId();
        const link = freshLink();

        const first = yield* applied(store, planWrite(iCalUId, planned(link)));

        const moved = yield* applied(
          store,
          planWrite(
            iCalUId,
            planned(link, {
              startsAt: at("2027-03-01T11:00:00.000Z"),
              endsAt: at("2027-03-01T11:30:00.000Z"),
            }),
            { expectedVersion: Option.some(1), newBotSession: Option.none() },
          ),
        );

        const session = Option.getOrThrow(yield* store.loadBotSession(wokenSession(first)));
        const meeting = Option.getOrThrow(yield* store.findMeeting(alice, plannedMeetingId(first)));

        assert.deepStrictEqual(moved.meetingId, first.meetingId);
        assert.deepStrictEqual(moved.wake, first.wake);
        assert.deepStrictEqual(
          Option.map(session.target, (target) => DateTime.formatIso(target.startsAt)),
          Option.some("2027-03-01T11:00:00.000Z"),
        );
        assert.strictEqual(DateTime.formatIso(session.scheduledFor), "2027-03-01T09:59:00.000Z");
        assert.deepStrictEqual(
          Option.map(session.meetingEndsAt, DateTime.formatIso),
          Option.some("2027-03-01T11:30:00.000Z"),
        );
        assert.strictEqual(DateTime.formatIso(meeting.startsAt), "2027-03-01T11:00:00.000Z");
        assert.strictEqual(meeting.botSessions.length, 1);
      }),
    );

    it.effect("wakes the active Bot Session when its link, name, message or standing changed", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const link = freshLink();

        const changes: ReadonlyArray<Partial<Omit<PlannedMeeting, "_tag">>> = [
          { link: freshLink() },
          { notetakerName: "Bob Notetaker" },
          { chatMessage: "Recording a transcript for Bob" },
          { standing: "skipped" },
        ];

        const woken = yield* Effect.forEach(changes, (change) =>
          Effect.gen(function* () {
            const iCalUId = freshICalUId();
            const first = yield* applied(store, planWrite(iCalUId, planned(link)));

            const changed = yield* applied(
              store,
              planWrite(iCalUId, planned(link, change), {
                expectedVersion: Option.some(1),
                newBotSession: Option.none(),
              }),
            );

            return Option.getOrNull(changed.wake) === Option.getOrNull(first.wake);
          }),
        );

        assert.deepStrictEqual(woken, [true, true, true, true]);
      }),
    );

    it.effect("wakes nothing when only what the Bot Session does not read changed", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const iCalUId = freshICalUId();
        const link = freshLink();

        const first = yield* applied(store, planWrite(iCalUId, planned(link)));

        const retitled = yield* applied(
          store,
          planWrite(
            iCalUId,
            planned(link, {
              title: Option.none(),
              endsAt: at("2027-03-01T10:45:00.000Z"),
              attendees: [
                { userId: alice, role: "organizer", response: "organizer" },
                { userId: carol, role: "attendee", response: "tentative" },
              ],
            }),
            {
              expectedVersion: Option.some(1),
              basis: { calendarRevision: 2, organizationVersion: 1 },
              newBotSession: Option.none(),
            },
          ),
        );

        const meeting = Option.getOrThrow(yield* store.findMeeting(alice, plannedMeetingId(first)));
        const state = Option.getOrThrow(yield* store.loadCalendarPlan(iCalUId));

        assert.isTrue(Option.isNone(retitled.wake));
        assert.deepStrictEqual(
          Option.map(meeting.calendar, (calendar) => Option.getOrNull(calendar.title)),
          Option.some(null),
        );
        assert.deepStrictEqual(state.basis, { calendarRevision: 2, organizationVersion: 1 });
        assert.deepStrictEqual(yield* attendeesOf(plannedMeetingId(first)), [
          [alice, "organizer", "organizer"],
          [carol, "attendee", "tentative"],
        ]);
      }),
    );

    it.effect("keeps one active Bot Session when a plan asks for another", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const iCalUId = freshICalUId();
        const link = freshLink();

        const first = yield* applied(store, planWrite(iCalUId, planned(link)));

        const again = yield* applied(
          store,
          planWrite(iCalUId, planned(link), { expectedVersion: Option.some(1) }),
        );

        const meeting = Option.getOrThrow(yield* store.findMeeting(alice, plannedMeetingId(first)));

        assert.isTrue(Option.isNone(again.wake));
        assert.strictEqual(meeting.botSessions.length, 1);
      }),
    );

    it.effect("keeps a Meeting that stopped being one, with the standing that says why", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const iCalUId = freshICalUId();
        const link = freshLink();

        const first = yield* applied(store, planWrite(iCalUId, planned(link)));

        const gone = yield* applied(
          store,
          planWrite(iCalUId, notAMeeting("no_copies"), {
            expectedVersion: Option.some(1),
            newBotSession: Option.none(),
          }),
        );

        const cancelled = Option.getOrThrow(yield* store.loadBotSession(wokenSession(first)));

        const linkRemoved = yield* applied(
          store,
          planWrite(iCalUId, notAMeeting("no_meeting_link"), {
            expectedVersion: Option.some(2),
            newBotSession: Option.none(),
          }),
        );

        const meeting = Option.getOrThrow(yield* store.findMeeting(alice, plannedMeetingId(first)));
        const state = Option.getOrThrow(yield* store.loadCalendarPlan(iCalUId));

        assert.deepStrictEqual(gone, { meetingId: first.meetingId, wake: first.wake });
        assert.deepStrictEqual(
          Option.map(cancelled.target, (target) => target.standing),
          Option.some("cancelled"),
        );
        assert.deepStrictEqual(linkRemoved, { meetingId: first.meetingId, wake: first.wake });
        assert.deepStrictEqual(
          Option.map(meeting.calendar, (calendar) => calendar.standing),
          Option.some("no_longer_a_meeting"),
        );
        assert.strictEqual(meeting.link, link);
        assert.deepStrictEqual(
          Option.map(state.meeting, (stored) => stored.standing),
          Option.some("no_longer_a_meeting"),
        );
      }),
    );

    it.effect("schedules a new Bot Session once the last one ended", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const iCalUId = freshICalUId();
        const link = freshLink();

        const first = yield* applied(store, planWrite(iCalUId, planned(link)));

        yield* store.commitChange(wokenSession(first), 0, {
          state: "cancelled",
          reason: "skipped",
          detail: Option.none(),
        });

        const ended = Option.getOrThrow(yield* store.loadCalendarPlan(iCalUId));

        const replanned = yield* applied(
          store,
          planWrite(iCalUId, planned(link), {
            expectedVersion: Option.some(1),
            at: at("2027-02-01T08:05:00.000Z"),
          }),
        );

        const meeting = Option.getOrThrow(yield* store.findMeeting(alice, plannedMeetingId(first)));
        const latest = Option.getOrThrow(yield* store.loadCalendarPlan(iCalUId));

        assert.deepStrictEqual(
          Option.flatMap(ended.meeting, (stored) =>
            Option.map(stored.latestBotSession, ({ id, state, reason }) => [id, state, reason]),
          ),
          Option.some([wokenSession(first), "cancelled", "skipped"]),
        );
        assert.notStrictEqual(wokenSession(replanned), wokenSession(first));
        assert.deepStrictEqual(
          meeting.botSessions.map((session) => [session.id, session.state]),
          [
            [wokenSession(first), "cancelled"],
            [wokenSession(replanned), "scheduled"],
          ],
        );
        assert.deepStrictEqual(
          Option.flatMap(latest.meeting, (stored) =>
            Option.map(stored.latestBotSession, ({ id }) => id),
          ),
          replanned.wake,
        );
      }),
    );

    it.effect("never gives a Bot Session sent by link a calendar target", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const iCalUId = freshICalUId();
        const link = freshLink();

        const plan = yield* applied(
          store,
          planWrite(
            iCalUId,
            planned(link, {
              startsAt: at("2027-04-01T10:00:00.000Z"),
              endsAt: at("2027-04-01T11:00:00.000Z"),
              standing: "bot_policy",
            }),
            { newBotSession: Option.none() },
          ),
        );

        const sent = yield* store.sendAdHoc(
          adHoc({ link, sentAt: at("2027-04-01T09:50:00.000Z") }),
        );

        const session = Option.getOrThrow(yield* store.loadBotSession(sent.botSessionId));

        assert.isTrue(Option.isNone(plan.wake));
        assert.strictEqual(sent.meetingId, plannedMeetingId(plan));
        assert.isTrue(sent.created);
        assert.isTrue(Option.isNone(session.target));
      }),
    );

    it.effect("commits the start, link and names a calendar change carries", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const link = freshLink();
        const result = yield* applied(store, planWrite(freshICalUId(), planned(freshLink())));

        const committed = yield* store.commitChange(wokenSession(result), 0, {
          state: "scheduled",
          reason: "calendar_updated",
          detail: Option.none(),
          scheduledFor: at("2027-03-01T10:59:00.000Z"),
          link,
          notetakerName: "Bob Notetaker",
          chatMessage: "Recording a transcript for Bob",
        });

        const session = Option.getOrThrow(yield* store.loadBotSession(wokenSession(result)));

        assert.strictEqual(committed, "committed");
        assert.strictEqual(DateTime.formatIso(session.scheduledFor), "2027-03-01T10:59:00.000Z");
        assert.strictEqual(session.link, link);
        assert.strictEqual(session.notetakerName, "Bob Notetaker");
        assert.strictEqual(session.chatMessage, "Recording a transcript for Bob");
        assert.strictEqual(session.version, 1);
      }),
    );

    it.effect("lists the plans of Meetings starting in a window, up to but not at its end", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;

        const planAt = (iso: string) =>
          Effect.gen(function* () {
            const iCalUId = freshICalUId();
            yield* applied(
              store,
              planWrite(
                iCalUId,
                planned(freshLink(), {
                  startsAt: at(iso),
                  endsAt: DateTime.add(at(iso), { minutes: 30 }),
                }),
                { basis: { calendarRevision: 4, organizationVersion: 2 } },
              ),
            );

            return iCalUId;
          });

        yield* planAt("2031-05-31T23:59:59.999Z");
        const atStart = yield* planAt("2031-06-01T00:00:00.000Z");
        const inside = yield* planAt("2031-06-10T12:00:00.000Z");
        yield* planAt("2031-06-15T00:00:00.000Z");

        const bases = yield* store.planBases({
          from: at("2031-06-01T00:00:00.000Z"),
          to: at("2031-06-15T00:00:00.000Z"),
        });

        assert.deepStrictEqual(bases, [
          { iCalUId: atStart, calendarRevision: 4, organizationVersion: 2 },
          { iCalUId: inside, calendarRevision: 4, organizationVersion: 2 },
        ]);
      }),
    );

    it.effect("lists a plan that makes no Meeting by the start it was planned with", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const noLink = freshICalUId();
        const gone = freshICalUId();
        const basis = { calendarRevision: 3, organizationVersion: 2 };

        yield* applied(
          store,
          planWrite(noLink, notAMeeting("no_meeting_link"), {
            basis,
            startsAt: Option.some(at("2032-06-03T09:00:00.000Z")),
            newBotSession: Option.none(),
          }),
        );

        yield* applied(
          store,
          planWrite(gone, notAMeeting("no_meeting_link"), {
            basis,
            startsAt: Option.some(at("2032-06-04T09:00:00.000Z")),
            newBotSession: Option.none(),
          }),
        );

        yield* applied(
          store,
          planWrite(gone, notAMeeting("no_copies"), {
            expectedVersion: Option.some(1),
            basis: { calendarRevision: 4, organizationVersion: 2 },
            newBotSession: Option.none(),
          }),
        );

        const bases = yield* store.planBases({
          from: at("2032-06-01T00:00:00.000Z"),
          to: at("2032-06-15T00:00:00.000Z"),
        });

        assert.deepStrictEqual(bases, [
          { iCalUId: noLink, calendarRevision: 3, organizationVersion: 2 },
          { iCalUId: gone, calendarRevision: 4, organizationVersion: 2 },
        ]);
      }),
    );

    it.effect("lists the calendar Meetings a Member owns that are not over by the window", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;

        const planFor = (ownerId: UserId, startsAt: string, endsAt: string) =>
          Effect.gen(function* () {
            const iCalUId = freshICalUId();
            yield* applied(
              store,
              planWrite(
                iCalUId,
                planned(freshLink(), { ownerId, startsAt: at(startsAt), endsAt: at(endsAt) }),
                { newBotSession: Option.none() },
              ),
            );

            return iCalUId;
          });

        yield* planFor(carol, "2028-01-01T08:00:00.000Z", "2028-01-01T09:00:00.000Z");

        const running = yield* planFor(
          carol,
          "2028-01-01T08:30:00.000Z",
          "2028-01-01T09:30:00.000Z",
        );

        const later = yield* planFor(carol, "2028-01-05T10:00:00.000Z", "2028-01-05T11:00:00.000Z");

        yield* planFor(carol, "2028-01-15T09:00:00.000Z", "2028-01-15T10:00:00.000Z");
        yield* planFor(bob, "2028-01-02T10:00:00.000Z", "2028-01-02T11:00:00.000Z");
        yield* store.sendAdHoc(
          adHoc({ ownerId: carol, link: freshLink(), sentAt: at("2028-01-03T10:00:00.000Z") }),
        );

        const owned = yield* store.upcomingCalendarMeetingsOf(carol, {
          from: at("2028-01-01T09:00:00.000Z"),
          to: at("2028-01-15T09:00:00.000Z"),
        });

        assert.deepStrictEqual(owned, [running, later]);
      }),
    );

    it.effect("records each Skip once and reads them by iCalUId", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;
        const first = freshICalUId();
        const second = freshICalUId();
        const skippedAt = at("2027-02-01T09:00:00.000Z");

        const firstMeeting = plannedMeetingId(
          yield* applied(store, planWrite(first, planned(freshLink()))),
        );

        const secondMeeting = plannedMeetingId(
          yield* applied(store, planWrite(second, planned(freshLink()))),
        );

        yield* store.skip(firstMeeting, alice, skippedAt);
        yield* store.skip(firstMeeting, alice, skippedAt);
        yield* store.skip(firstMeeting, bob, skippedAt);
        yield* store.skip(secondMeeting, carol, skippedAt);

        const skips = yield* store.skipsOf([first, second, freshICalUId()]);
        const none = yield* store.skipsOf([]);

        assert.deepStrictEqual(
          [first, second].map((iCalUId) => Arr.sort([...(skips.get(iCalUId) ?? [])], Order.String)),
          [[alice, bob], [carol]],
        );
        assert.strictEqual(skips.size, 2);
        assert.strictEqual(none.size, 0);
      }),
    );
  });
});

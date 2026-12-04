import { assert, describe, layer } from "@effect/vitest";
import { MeetingStore } from "@meeting-assistant/core/meetings";
import type { AdHocSend } from "@meeting-assistant/core/meetings";
import { LeaveRules } from "@meeting-assistant/core/organization";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { BotSessionId, MeetingLink } from "@meeting-assistant/domain/meetings/meeting";
import { Array as Arr, DateTime, Duration, Effect, Exit, Layer, Option } from "effect";
import { SqlClient } from "effect/sql";

import { MeetingRepositoryLayer } from "./meeting.repository.ts";
import { PgTestLayer } from "./testing/pg-test.ts";

const alice = UserId.make("user-alice");

const bob = UserId.make("user-bob");

const carol = UserId.make("user-carol");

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

const seedUsers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    insert into "users" ("id", "name", "email", "emailVerified")
    values ('user-alice', 'Alice', 'alice@example.com', true),
           ('user-bob', 'Bob', 'bob@example.com', true),
           ('user-carol', 'Carol', 'carol@example.com', true)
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

    it.effect("finds a Meeting only for its Owner", () =>
      Effect.gen(function* () {
        const store = yield* MeetingStore;

        const sent = yield* store.sendAdHoc(
          adHoc({ link: freshLink(), sentAt: at("2026-12-01T10:00:00.000Z") }),
        );

        assert.isTrue(Option.isNone(yield* store.findMeeting(bob, sent.meetingId)));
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
  });
});

import { assert, describe, it } from "@effect/vitest";
import { CalendarSyncStatus } from "@meeting-assistant/domain/calendar/calendar-sync-status";
import { User, UserId } from "@meeting-assistant/domain/identity/user";
import { BotSessionId, MeetingId, MeetingLink } from "@meeting-assistant/domain/meetings/meeting";
import type { BotSessionState } from "@meeting-assistant/domain/meetings/meeting";
import type {
  MeetingNotDeletableError,
  MeetingNotFoundError,
  MeetingNotSkippableError,
  NotMeetingOwnerError,
  NotMeetingOwnerOrAdminError,
} from "@meeting-assistant/domain/meetings/meeting.errors";
import type { BotPolicy } from "@meeting-assistant/domain/organization/organization";
import {
  NotAMemberError,
  NotAnAdminError,
} from "@meeting-assistant/domain/organization/organization.errors";
import { Array as Arr, DateTime, Duration, Effect, Layer, Option, Predicate, Ref } from "effect";
import { TestClock } from "effect/testing";

import {
  CalendarService,
  CalendarUnavailableError,
  GraphEventId,
  ICalUId,
} from "../calendar/index.ts";
import type { CalendarEventCopy, CalendarEventGroup } from "../calendar/index.ts";
import {
  OrganizationService,
  defaultOrganizationPolicy,
  leaveRulesOf,
} from "../organization/index.ts";
import type { MemberRecord } from "../organization/index.ts";
import { BotPolicyStore } from "./bot-policy.store.ts";
import { TranscriptionOutcome } from "./bot-session-machine.ts";
import type { MailboxMessage } from "./bot-session-machine.ts";
import { BotSessionMailbox } from "./bot-session-mailbox.ts";
import { CalendarPlan } from "./calendar-plan.ts";
import { standingOf } from "./calendar-planning.ts";
import { MeetingStore } from "./meeting.store.ts";
import type {
  AdHocSend,
  BotSessionWithHistory,
  CalendarPlanState,
  CalendarPlanWrite,
  DeletionTarget,
  MeetingRecord,
  MeetingStoreApi,
  StoredCalendarMeeting,
} from "./meeting.store.ts";
import { BotSessionUnavailableError } from "./meetings.errors.ts";
import { MeetingsService } from "./meetings.service.ts";
import { RecordingArchive } from "./recording-archive.ts";
import type { RecordingArchiveApi } from "./recording-archive.ts";

const at = (time: string) => DateTime.makeUnsafe(`2026-12-04T${time}:00.000Z`);

const ana = new User({
  id: UserId.make("user-ana"),
  name: "Łucja Nowak",
  email: "lucja@example.com",
});

const meetingId = MeetingId.make("1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f");

const firstSessionId = BotSessionId.make("8a5f1c9e-3b2d-4e7f-9a1b-2c3d4e5f6a7b");

const secondSessionId = BotSessionId.make("9b6a2d0f-4c3e-4f80-8b2c-3d4e5f6a7b8c");

const link = MeetingLink.make("https://meet.google.com/abc-defg-hij");

const botSession = (
  id: BotSessionId,
  state: BotSessionState,
  createdAt: string,
  history: BotSessionWithHistory["history"],
): BotSessionWithHistory => ({
  id,
  meetingId,
  state,
  version: history.length,
  attempt: 0,
  link,
  notetakerName: "Lucja Nowak Notetaker",
  chatMessage: "Recording a transcript for Łucja Nowak",
  rules: {
    lobbyTimeout: Duration.minutes(30),
    leaveRules: leaveRulesOf(defaultOrganizationPolicy),
  },
  meetingEndsAt: Option.none(),
  target: Option.none(),
  scheduledFor: at(createdAt),
  recordingStartedAt: Option.none(),
  recordingEndedAt: Option.none(),
  endedAt: Option.none(),
  createdAt: at(createdAt),
  history,
});

const entry = (
  version: number,
  time: string,
  state: BotSessionState,
  reason: BotSessionWithHistory["history"][number]["reason"],
) => ({ version, at: at(time), state, reason, detail: Option.none() });

const notAdmitted = botSession(firstSessionId, "not_admitted", "09:00", [
  entry(1, "09:00", "scheduled", "sent"),
  entry(2, "09:00", "starting", "bot_started"),
  entry(3, "09:01", "in_lobby", "lobby_reached"),
  entry(4, "09:31", "not_admitted", "lobby_timeout"),
]);

const recording = botSession(secondSessionId, "recording", "09:40", [
  entry(1, "09:40", "scheduled", "sent"),
  entry(2, "09:40", "starting", "bot_started"),
  entry(3, "09:42", "recording", "admitted"),
]);

const meeting = (botSessions: ReadonlyArray<BotSessionWithHistory>): MeetingRecord => ({
  id: meetingId,
  calendar: Option.none(),
  ownerId: ana.id,
  link,
  platform: "meet",
  startsAt: at("09:00"),
  endsAt: Option.none(),
  createdAt: at("09:00"),
  botSessions,
  sharedWith: [],
});

interface Mailbox {
  readonly sent: Ref.Ref<ReadonlyArray<string>>;
  readonly down: Ref.Ref<ReadonlyArray<BotSessionId>>;
}

const describeMessage = (id: BotSessionId, message: MailboxMessage) =>
  `${message._tag}:${id === firstSessionId ? "first" : "second"}`;

const makeMailbox = Effect.gen(function* () {
  const mailbox: Mailbox = {
    sent: yield* Ref.make<ReadonlyArray<string>>([]),
    down: yield* Ref.make<ReadonlyArray<BotSessionId>>([]),
  };

  return mailbox;
});

const withService = <A, E>(
  store: Partial<MeetingStoreApi>,
  test: (service: MeetingsService["Service"], mailbox: Mailbox) => Effect.Effect<A, E>,
  existingMailbox?: Mailbox,
  archive: Partial<RecordingArchiveApi> = {},
) =>
  Effect.gen(function* () {
    const mailbox = existingMailbox ?? (yield* makeMailbox);

    const mailboxLayer = Layer.succeed(BotSessionMailbox, {
      send: (id, message) =>
        Effect.flatMap(Ref.get(mailbox.down), (down) =>
          down.includes(id)
            ? Effect.fail(new BotSessionUnavailableError({ botSessionId: id, cause: "no answer" }))
            : Ref.update(mailbox.sent, (sent) => [...sent, describeMessage(id, message)]),
        ),
    });

    const service = yield* MeetingsService.pipe(
      Effect.provide(
        Layer.effect(MeetingsService, MeetingsService.make).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(MeetingStore, store),
              mailboxLayer,
              Layer.mock(RecordingArchive, archive),
              Layer.mock(OrganizationService, {
                snapshot: Effect.succeed({
                  version: 0,
                  policy: defaultOrganizationPolicy,
                  connection: Option.none(),
                  members: [memberOf(ana)],
                }),
                requireMember: (user) =>
                  user.id === ana.id
                    ? Effect.succeed(memberOf(ana))
                    : Effect.fail(new NotAMemberError()),
              }),
              Layer.mock(CalendarService, {}),
              Layer.mock(BotPolicyStore, {}),
            ),
          ),
        ),
      ),
    );

    return yield* test(service, mailbox);
  });

const findsOnly = (record: MeetingRecord): Partial<MeetingStoreApi> => ({
  findMeeting: (ownerId, id) =>
    Effect.succeed(
      ownerId === record.ownerId && id === record.id ? Option.some(record) : Option.none(),
    ),
});

describe("MeetingsService.sendBot", () => {
  it.effect("sends a Notetaker named after the Owner and arms its Bot Session", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(at("10:00")));
      const sends = yield* Ref.make<ReadonlyArray<AdHocSend>>([]);

      yield* withService(
        {
          ...findsOnly(meeting([recording])),
          sendAdHoc: (request) =>
            Effect.as(
              Ref.update(sends, (all) => [...all, request]),
              {
                meetingId,
                botSessionId: secondSessionId,
                created: true,
              },
            ),
        },
        (service, mailbox) =>
          Effect.gen(function* () {
            const sent = yield* service.sendBot(ana, link);

            assert.strictEqual(sent.id, meetingId);
            assert.deepStrictEqual(yield* Ref.get(mailbox.sent), ["Wake:second"]);
          }),
      );

      const [request] = yield* Ref.get(sends);

      assert.isDefined(request);
      assert.deepStrictEqual(
        {
          ownerId: request.ownerId,
          platform: request.platform,
          sentAt: DateTime.formatIso(request.sentAt),
          reuseSince: DateTime.formatIso(request.reuseSince),
          notetakerName: request.notetakerName,
          chatMessage: request.chatMessage,
          lobbyTimeout: Duration.toMinutes(request.rules.lobbyTimeout),
        },
        {
          ownerId: ana.id,
          platform: "meet",
          sentAt: "2026-12-04T10:00:00.000Z",
          reuseSince: "2026-12-04T09:00:00.000Z",
          notetakerName: "Lucja Nowak Notetaker",
          chatMessage: "Recording a transcript for Łucja Nowak",
          lobbyTimeout: 30,
        },
      );
    }),
  );

  it.effect("returns the Meeting even when its Bot Session did not answer the wake", () =>
    withService(
      {
        ...findsOnly(meeting([recording])),
        sendAdHoc: () =>
          Effect.succeed({ meetingId, botSessionId: secondSessionId, created: false }),
      },
      (service, mailbox) =>
        Effect.gen(function* () {
          yield* Ref.set(mailbox.down, [secondSessionId]);

          const sent = yield* service.sendBot(ana, link);

          assert.strictEqual(sent.botSessions[0]?.state, "recording");
        }),
    ),
  );

  it.effect("refuses a User who is not a current Member and sends nothing", () =>
    Effect.gen(function* () {
      const sends = yield* Ref.make(0);

      yield* withService(
        {
          sendAdHoc: () =>
            Effect.as(
              Ref.update(sends, (count) => count + 1),
              {
                meetingId,
                botSessionId: secondSessionId,
                created: true,
              },
            ),
        },
        (service, mailbox) =>
          Effect.gen(function* () {
            const error = yield* Effect.flip(service.sendBot(outsider, link));

            assert.strictEqual(error._tag, "NotAMemberError");
            assert.deepStrictEqual(yield* Ref.get(mailbox.sent), []);
          }),
      );

      assert.strictEqual(yield* Ref.get(sends), 0);
    }),
  );
});

describe("MeetingsService.getMeeting", () => {
  it.effect("shows Bot Sessions newest first, each with its history in sentences", () =>
    withService(findsOnly(meeting([notAdmitted, recording])), (service) =>
      Effect.gen(function* () {
        const found = yield* service.getMeeting(ana.id, meetingId);

        assert.deepStrictEqual(
          found.botSessions.map((session) => session.id),
          [secondSessionId, firstSessionId],
        );
        assert.deepStrictEqual(
          found.botSessions[1]?.history.map((item) => item.text),
          [
            "Notetaker sent.",
            "The Notetaker is starting.",
            "The Notetaker is waiting in the lobby to be let in.",
            "Nobody let the Notetaker in within 30 min.",
          ],
        );
        assert.strictEqual(found.summary, "The Notetaker was let in and is recording.");
      }),
    ),
  );

  it.effect("hides a Meeting from anyone but its Owner", () =>
    withService(findsOnly(meeting([recording])), (service) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          service.getMeeting(UserId.make("user-someone-else"), meetingId),
        );

        assert.strictEqual(error._tag, "MeetingNotFoundError");
      }),
    ),
  );
});

describe("MeetingsService.cancelBot", () => {
  it.effect("sends Cancel to the latest Bot Session and returns the Meeting as it is now", () =>
    Effect.gen(function* () {
      const mailbox = yield* makeMailbox;

      yield* withService(
        {
          findMeeting: () =>
            Effect.map(Ref.get(mailbox.sent), (sent) =>
              Option.some(
                sent.includes("Cancel:second")
                  ? meeting([notAdmitted, { ...recording, state: "cancelled" }])
                  : meeting([notAdmitted, recording]),
              ),
            ),
        },
        (service) =>
          Effect.gen(function* () {
            const cancelled = yield* service.cancelBot(ana.id, meetingId);

            assert.deepStrictEqual(yield* Ref.get(mailbox.sent), ["Cancel:second"]);
            assert.strictEqual(cancelled.botSessions[0]?.state, "cancelled");
          }),
        mailbox,
      );
    }),
  );

  it.effect("refuses once recording has ended and sends nothing", () =>
    withService(findsOnly(meeting([{ ...recording, state: "processing" }])), (service, mailbox) =>
      Effect.gen(function* () {
        const refusedIn = yield* service.cancelBot(ana.id, meetingId).pipe(
          Effect.as(null),
          Effect.catchTag("BotNotCancellableError", (error) => Effect.succeed(error.state)),
        );

        assert.strictEqual(refusedIn, "processing");
        assert.deepStrictEqual(yield* Ref.get(mailbox.sent), []);
      }),
    ),
  );

  it.effect("answers a second cancel with the cancelled Meeting", () =>
    withService(findsOnly(meeting([{ ...recording, state: "cancelled" }])), (service, mailbox) =>
      Effect.gen(function* () {
        const cancelled = yield* service.cancelBot(ana.id, meetingId);

        assert.strictEqual(cancelled.botSessions[0]?.state, "cancelled");
        assert.deepStrictEqual(yield* Ref.get(mailbox.sent), []);
      }),
    ),
  );

  it.effect("checks Access before it sends anything", () =>
    withService(findsOnly(meeting([recording])), (service, mailbox) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          service.cancelBot(UserId.make("user-someone-else"), meetingId),
        );

        assert.strictEqual(error._tag, "MeetingNotFoundError");
        assert.deepStrictEqual(yield* Ref.get(mailbox.sent), []);
      }),
    ),
  );

  it.effect("fails as unreachable when the Bot Session does not answer", () =>
    withService(findsOnly(meeting([recording])), (service, mailbox) =>
      Effect.gen(function* () {
        yield* Ref.set(mailbox.down, [secondSessionId]);

        const error = yield* Effect.flip(service.cancelBot(ana.id, meetingId));

        assert.strictEqual(error._tag, "BotSessionUnreachableError");
      }),
    ),
  );
});

describe("MeetingsService.listMeetings", () => {
  it.effect("summarises each Meeting by its latest Bot Session", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(at("10:00")));

      yield* withService(
        {
          listMeetings: (ownerId, range) =>
            Effect.succeed(
              ownerId === ana.id && DateTime.formatIso(range.from) === "2026-11-27T10:00:00.000Z"
                ? [
                    meeting([notAdmitted, recording]),
                    { ...meeting([]), id: MeetingId.make("2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a") },
                  ]
                : [],
            ),
        },
        (service) =>
          Effect.gen(function* () {
            const listed = yield* service.listMeetings(ana.id, {});

            assert.deepStrictEqual(
              listed.map((summary) => ({ state: summary.state, summary: summary.summary })),
              [
                { state: "recording", summary: "The Notetaker was let in and is recording." },
                { state: null, summary: "No Notetaker has been sent to this meeting." },
              ],
            );
          }),
      );
    }),
  );
});

describe("MeetingsService for Transcripts and the sweep", () => {
  it.effect("lists the recorded Meetings a current Member reads, and none to anyone else", () =>
    withService(
      {
        listRecordedMeetings: (reader) =>
          Effect.succeed([{ meetingId, title: Option.some(`read by ${reader}`) }]),
      },
      (service) =>
        Effect.gen(function* () {
          const member = yield* service.listRecordedMeetings(ana.id);
          const stranger = yield* service.listRecordedMeetings(UserId.make("user-not-a-member"));

          assert.deepStrictEqual(member, [{ meetingId, title: Option.some(`read by ${ana.id}`) }]);
          assert.deepStrictEqual(stranger, []);
        }),
    ),
  );

  it.effect("tells Transcripts the latest Bot Session's state and why", () =>
    withService(findsOnly(meeting([notAdmitted, recording])), (service) =>
      Effect.gen(function* () {
        const access = yield* service.requireAccess(ana.id, meetingId);

        assert.deepStrictEqual(Option.getOrThrow(access.latestBotSession), {
          id: secondSessionId,
          state: "recording",
          reason: "admitted",
        });
      }),
    ),
  );

  it.effect("passes the transcription outcome to the Bot Session", () =>
    withService({}, (service, mailbox) =>
      Effect.gen(function* () {
        yield* service.reportTranscription(
          firstSessionId,
          TranscriptionOutcome.cases.Transcribed.make({}),
        );

        assert.deepStrictEqual(yield* Ref.get(mailbox.sent), ["TranscriptionFinished:first"]);
      }),
    ),
  );

  it.effect("wakes every overdue Bot Session and counts the ones that answered", () =>
    withService(
      { findOverdue: () => Effect.succeed([firstSessionId, secondSessionId]) },
      (service, mailbox) =>
        Effect.gen(function* () {
          yield* Ref.set(mailbox.down, [secondSessionId]);

          const woken = yield* service.wakeOverdue;

          assert.strictEqual(woken, 1);
          assert.deepStrictEqual(yield* Ref.get(mailbox.sent), ["Wake:first"]);
        }),
    ),
  );

  it.effect("reads a Bot Session's Meeting, state and recording start for Transcripts", () =>
    withService(
      {
        loadBotSession: (id) =>
          Effect.succeed(
            id === secondSessionId
              ? Option.some({ ...recording, recordingStartedAt: Option.some(at("09:42")) })
              : Option.none(),
          ),
      },
      (service) =>
        Effect.gen(function* () {
          const found = Option.getOrThrow(yield* service.readBotSession(secondSessionId));

          assert.strictEqual(found.meetingId, meetingId);
          assert.strictEqual(found.state, "recording");
          assert.deepStrictEqual(
            Option.map(found.recordingStartedAt, DateTime.formatIso),
            Option.some("2026-12-04T09:42:00.000Z"),
          );
          assert.isTrue(Option.isNone(yield* service.readBotSession(firstSessionId)));
        }),
    ),
  );

  it.effect("discards the Recording of a cancelled Bot Session and keeps any other", () =>
    Effect.gen(function* () {
      const removed = yield* Ref.make<ReadonlyArray<BotSessionId>>([]);

      const cancelled = botSession(firstSessionId, "cancelled", "09:00", [
        entry(1, "09:00", "scheduled", "sent"),
        entry(2, "09:05", "cancelled", "cancelled_by_owner"),
      ]);

      yield* withService(
        {
          loadBotSession: (id) => Effect.succeedSome(id === firstSessionId ? cancelled : recording),
        },
        (service) =>
          Effect.gen(function* () {
            yield* service.discardCancelledRecording(firstSessionId);
            yield* service.discardCancelledRecording(secondSessionId);
          }),
        undefined,
        { remove: (id) => Ref.update(removed, (ids) => [...ids, id]) },
      );

      assert.deepStrictEqual(yield* Ref.get(removed), [firstSessionId]);
    }),
  );
});

const ben = new User({ id: UserId.make("user-ben"), name: "Ben Ito", email: "ben@example.com" });

const outsider = new User({
  id: UserId.make("user-zed"),
  name: "Zed Outside",
  email: "zed@elsewhere.example",
});

const memberOf = (user: User, isAdmin = false): MemberRecord => ({
  userId: user.id,
  objectId: Option.none(),
  name: user.name,
  email: user.email,
  addresses: [user.email],
  isAdmin,
});

const occurrenceId = (day: number) => ICalUId.make(`040000008200E00074C5B7101A82E008-day-${day}`);

const teamsJoinUrl = "https://teams.microsoft.com/meet/4387520962?p=Xc9Rk2";

const copyFor = (
  holder: User,
  iCalUId: ICalUId,
  overrides: Partial<CalendarEventCopy> = {},
): CalendarEventCopy => ({
  memberId: holder.id,
  graphEventId: GraphEventId.make(`AAMk-${holder.id}-${iCalUId}`),
  iCalUId,
  kind: "single",
  seriesMasterId: Option.none(),
  subject: Option.some("Roadmap review"),
  startsAt: at("10:00"),
  endsAt: at("10:30"),
  allDay: false,
  cancelled: false,
  isPrivate: false,
  organizer: Option.some({ name: ana.name, address: ana.email }),
  isOrganizer: holder.id === ana.id,
  response: holder.id === ana.id ? "organizer" : "accepted",
  respondedAt: Option.none(),
  attendees: [],
  onlineMeetingUrl: Option.some(teamsJoinUrl),
  location: Option.none(),
  bodyUrls: [],
  lastModifiedAt: at("08:00"),
  ...overrides,
});

const teamsMeeting = (
  iCalUId: ICalUId,
  revision: number,
  overrides: Partial<CalendarEventCopy> = {},
): CalendarEventGroup => ({
  iCalUId,
  revision,
  copies: [ana, ben].map((holder) => copyFor(holder, iCalUId, overrides)),
});

const sessionFor = (iCalUId: ICalUId) =>
  BotSessionId.make(
    `7c1d2e3f-4a5b-4c6d-8e7f-${iCalUId.slice(-5).replace(/\D/g, "0").padStart(12, "0")}`,
  );

interface Planning {
  readonly groups: Ref.Ref<ReadonlyMap<ICalUId, CalendarEventGroup>>;
  readonly plans: Ref.Ref<ReadonlyMap<ICalUId, CalendarPlanState>>;
  readonly writes: Ref.Ref<ReadonlyArray<CalendarPlanWrite>>;
  readonly staleWrites: Ref.Ref<number>;
  readonly skips: Ref.Ref<ReadonlyMap<ICalUId, ReadonlySet<UserId>>>;
  readonly policies: Ref.Ref<ReadonlyMap<UserId, BotPolicy>>;
  readonly refreshed: Ref.Ref<ReadonlyArray<ICalUId>>;
  readonly calendarDown: Ref.Ref<boolean>;
  readonly organizationVersion: Ref.Ref<number>;
}

const storedMeeting = (
  write: CalendarPlanWrite,
  before: Option.Option<StoredCalendarMeeting>,
): Option.Option<StoredCalendarMeeting> =>
  CalendarPlan.match(write.plan, {
    NotAMeeting: () =>
      Option.map(before, (meeting) => ({ ...meeting, standing: standingOf(write.plan) })),
    CalendarMeeting: (planned) =>
      Option.some({
        meetingId,
        ownerId: planned.ownerId,
        startsAt: planned.startsAt,
        endsAt: planned.endsAt,
        link: planned.link,
        standing: planned.standing,
        notetakerName: planned.notetakerName,
        chatMessage: planned.chatMessage,
        latestBotSession: Option.isSome(write.newBotSession)
          ? Option.some({
              id: sessionFor(write.iCalUId),
              state: "scheduled" as const,
              reason: "calendar_scheduled" as const,
              recordingStartedAt: Option.none(),
            })
          : Option.flatMap(before, (meeting) => meeting.latestBotSession),
      }),
  });

const planningStore = (planning: Planning): Partial<MeetingStoreApi> => ({
  loadCalendarPlan: (iCalUId) =>
    Effect.map(Ref.get(planning.plans), (plans) => Option.fromUndefinedOr(plans.get(iCalUId))),
  skipsOf: () => Ref.get(planning.skips),
  skip: (_, userId) =>
    Ref.update(
      planning.skips,
      (skips) => new Map([...skips, [occurrenceId(1), new Set([userId])]]),
    ),
  planBases: () =>
    Effect.map(Ref.get(planning.plans), (plans) =>
      [...plans].map(([iCalUId, { basis }]) => ({ iCalUId, ...basis })),
    ),
  upcomingCalendarMeetingsOf: () =>
    Effect.map(Ref.get(planning.plans), (plans) => [...plans.keys()]),
  applyCalendarPlan: (write) =>
    Effect.gen(function* () {
      const stale = yield* Ref.getAndUpdate(planning.staleWrites, (left) => Math.max(0, left - 1));
      const current = Option.fromUndefinedOr((yield* Ref.get(planning.plans)).get(write.iCalUId));
      const expected = Option.map(current, (state) => state.version);

      const unexpected =
        Option.getOrElse(expected, () => -1) !== Option.getOrElse(write.expectedVersion, () => -1);

      if (stale > 0 || unexpected) {
        return "stale" as const;
      }

      const meeting = storedMeeting(
        write,
        Option.flatMap(current, (state) => state.meeting),
      );

      yield* Ref.update(planning.writes, (writes) => [...writes, write]);
      yield* Ref.update(
        planning.plans,
        (plans) =>
          new Map([
            ...plans,
            [
              write.iCalUId,
              {
                version: Option.getOrElse(expected, () => 0) + 1,
                basis: write.basis,
                meeting,
              },
            ],
          ]),
      );

      return {
        meetingId: Option.map(meeting, (found) => found.meetingId),
        wake: Option.isSome(write.newBotSession)
          ? Option.some(sessionFor(write.iCalUId))
          : Option.flatMap(meeting, (found) => Option.map(found.latestBotSession, ({ id }) => id)),
      };
    }),
});

const withPlanning = <A, E>(
  setup: {
    readonly groups: ReadonlyArray<CalendarEventGroup>;
    readonly store?: (planning: Planning) => Partial<MeetingStoreApi>;
    readonly policies?: ReadonlyMap<UserId, BotPolicy>;
    readonly staleWrites?: number;
  },
  test: (
    service: MeetingsService["Service"],
    planning: Planning,
    mailbox: Mailbox,
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(at("08:00")));
    const mailbox = yield* makeMailbox;

    const planning: Planning = {
      groups: yield* Ref.make<ReadonlyMap<ICalUId, CalendarEventGroup>>(
        new Map(setup.groups.map((group) => [group.iCalUId, group])),
      ),
      plans: yield* Ref.make<ReadonlyMap<ICalUId, CalendarPlanState>>(new Map()),
      writes: yield* Ref.make<ReadonlyArray<CalendarPlanWrite>>([]),
      staleWrites: yield* Ref.make(setup.staleWrites ?? 0),
      skips: yield* Ref.make<ReadonlyMap<ICalUId, ReadonlySet<UserId>>>(new Map()),
      policies: yield* Ref.make(setup.policies ?? new Map<UserId, BotPolicy>()),
      refreshed: yield* Ref.make<ReadonlyArray<ICalUId>>([]),
      calendarDown: yield* Ref.make(false),
      organizationVersion: yield* Ref.make(4),
    };

    const snapshot = Effect.map(Ref.get(planning.organizationVersion), (version) => ({
      version,
      policy: defaultOrganizationPolicy,
      connection: Option.some({ connectedAt: at("07:00") }),
      members: [memberOf(ana, true), memberOf(ben)],
    }));

    const requireMember = (user: User) =>
      Effect.flatMap(snapshot, ({ members }) =>
        Effect.fromOption(Arr.findFirst(members, (member) => member.userId === user.id)).pipe(
          Effect.mapError(() => new NotAMemberError()),
        ),
      );

    const organizationLayer = Layer.mock(OrganizationService, {
      snapshot,
      requireMember,
      requireAdmin: (user, operation) =>
        Effect.flatMap(snapshot, ({ members }) =>
          Effect.fromOption(
            Option.filter(
              Arr.findFirst(members, (member) => member.userId === user.id),
              (member) => member.isAdmin,
            ),
          ).pipe(Effect.mapError(() => new NotAnAdminError({ operation }))),
        ),
    });

    const calendarLayer = Layer.mock(CalendarService, {
      groups: (iCalUIds) =>
        Effect.map(Ref.get(planning.groups), (groups) =>
          iCalUIds.flatMap((iCalUId) =>
            Option.toArray(Option.fromUndefinedOr(groups.get(iCalUId))),
          ),
        ),
      revisions: () =>
        Effect.map(Ref.get(planning.groups), (groups) =>
          [...groups.values()].map(({ iCalUId, revision }) => ({ iCalUId, revision })),
        ),
      refreshGroup: (iCalUId) =>
        Effect.flatMap(Ref.get(planning.calendarDown), (down) =>
          down
            ? Effect.fail(new CalendarUnavailableError({ iCalUId, cause: "Graph is down" }))
            : Ref.update(planning.refreshed, (refreshed) => [...refreshed, iCalUId]),
        ),
      statusOf: () =>
        Effect.succeed(
          new Map([
            [
              ana.id,
              new CalendarSyncStatus({
                state: "current",
                changeNotifications: true,
                lastSyncedAt: at("07:55"),
                detail: null,
              }),
            ],
          ]),
        ),
    });

    const botPolicyLayer = Layer.mock(BotPolicyStore, {
      of: (userIds) =>
        Effect.map(
          Ref.get(planning.policies),
          (policies) =>
            new Map(
              userIds.flatMap((userId) =>
                Option.toArray(
                  Option.map(
                    Option.fromUndefinedOr(policies.get(userId)),
                    (policy) => [userId, policy] as const,
                  ),
                ),
              ),
            ),
        ),
      set: (userId, policy) =>
        Ref.update(planning.policies, (policies) => {
          const next = new Map(policies);

          Option.match(policy, {
            onNone: () => next.delete(userId),
            onSome: (chosen) => next.set(userId, chosen),
          });

          return next;
        }),
    });

    const mailboxLayer = Layer.succeed(BotSessionMailbox, {
      send: (id, message) => Ref.update(mailbox.sent, (sent) => [...sent, `${message._tag}:${id}`]),
    });

    const service = yield* MeetingsService.pipe(
      Effect.provide(
        Layer.effect(MeetingsService, MeetingsService.make).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(MeetingStore, {
                ...planningStore(planning),
                ...setup.store?.(planning),
              }),
              mailboxLayer,
              Layer.mock(RecordingArchive, {}),
              organizationLayer,
              calendarLayer,
              botPolicyLayer,
            ),
          ),
        ),
      ),
    );

    return yield* test(service, planning, mailbox);
  });

const writtenPlans = (planning: Planning) =>
  Effect.map(Ref.get(planning.writes), (writes) =>
    writes.map((write) => ({
      iCalUId: write.iCalUId,
      plan: CalendarPlan.match(write.plan, {
        NotAMeeting: ({ reason }) => reason,
        CalendarMeeting: ({ ownerId, standing, notetakerName }) =>
          `${ownerId} ${standing} ${notetakerName}`,
      }),
      scheduledFor: Option.getOrNull(
        Option.map(write.newBotSession, (session) => DateTime.formatIso(session.scheduledFor)),
      ),
    })),
  );

describe("MeetingsService.syncFromCalendar", () => {
  it.effect("plans one Meeting and one Notetaker for an internal Teams meeting and wakes it", () =>
    withPlanning({ groups: [teamsMeeting(occurrenceId(1), 1)] }, (service, planning, mailbox) =>
      Effect.gen(function* () {
        yield* service.syncFromCalendar([occurrenceId(1), occurrenceId(1)]);

        assert.deepStrictEqual(yield* writtenPlans(planning), [
          {
            iCalUId: occurrenceId(1),
            plan: "user-ana attend Lucja Nowak Notetaker",
            scheduledFor: "2026-12-04T09:59:00.000Z",
          },
        ]);
        assert.deepStrictEqual(yield* Ref.get(mailbox.sent), [
          `Wake:${sessionFor(occurrenceId(1))}`,
        ]);
      }),
    ),
  );

  it.effect(
    "records the start of a Calendar Event that is not a Meeting, so the sweep finds it",
    () =>
      withPlanning(
        {
          groups: [
            teamsMeeting(occurrenceId(2), 1, {
              onlineMeetingUrl: Option.none(),
              startsAt: at("13:00"),
              endsAt: at("13:30"),
            }),
            teamsMeeting(occurrenceId(3), 1),
          ],
        },
        (service, planning) =>
          Effect.gen(function* () {
            yield* service.syncFromCalendar([occurrenceId(2), occurrenceId(3)]);

            const starts = Object.fromEntries(
              (yield* Ref.get(planning.writes)).map((write) => [
                write.plan._tag,
                Option.getOrNull(Option.map(write.startsAt, DateTime.formatIso)),
              ]),
            );

            assert.deepStrictEqual(starts, {
              CalendarMeeting: "2026-12-04T10:00:00.000Z",
              NotAMeeting: "2026-12-04T13:00:00.000Z",
            });
          }),
      ),
  );

  it.effect("writes nothing when the Meeting is planned again from the same calendar", () =>
    withPlanning({ groups: [teamsMeeting(occurrenceId(1), 1)] }, (service, planning) =>
      Effect.gen(function* () {
        yield* service.syncFromCalendar([occurrenceId(1)]);
        yield* service.syncFromCalendar([occurrenceId(1)]);

        assert.strictEqual((yield* Ref.get(planning.writes)).length, 1);
      }),
    ),
  );

  it.effect("updates the Meeting and wakes its Bot Session when the meeting moves", () =>
    withPlanning({ groups: [teamsMeeting(occurrenceId(1), 1)] }, (service, planning, mailbox) =>
      Effect.gen(function* () {
        yield* service.syncFromCalendar([occurrenceId(1)]);
        yield* Ref.set(
          planning.groups,
          new Map([
            [
              occurrenceId(1),
              teamsMeeting(occurrenceId(1), 2, { startsAt: at("11:00"), endsAt: at("11:30") }),
            ],
          ]),
        );
        yield* service.syncFromCalendar([occurrenceId(1)]);

        const writes = yield* Ref.get(planning.writes);

        assert.deepStrictEqual(
          writes.map((write) => Option.isSome(write.newBotSession)),
          [true, false],
        );
        assert.deepStrictEqual(yield* Ref.get(mailbox.sent), [
          `Wake:${sessionFor(occurrenceId(1))}`,
          `Wake:${sessionFor(occurrenceId(1))}`,
        ]);
      }),
    ),
  );

  it.effect("gives no Notetaker to a meeting whose Organizer's Bot Policy is none", () =>
    withPlanning(
      { groups: [teamsMeeting(occurrenceId(1), 1)], policies: new Map([[ana.id, "none"]]) },
      (service, planning, mailbox) =>
        Effect.gen(function* () {
          yield* service.syncFromCalendar([occurrenceId(1)]);

          assert.deepStrictEqual(yield* writtenPlans(planning), [
            {
              iCalUId: occurrenceId(1),
              plan: "user-ana bot_policy Lucja Nowak Notetaker",
              scheduledFor: null,
            },
          ]);
          assert.deepStrictEqual(yield* Ref.get(mailbox.sent), []);
        }),
    ),
  );

  it.effect("gives each Occurrence of a daily Series its own Bot Session", () =>
    withPlanning(
      {
        groups: [1, 2, 3].map((day) =>
          teamsMeeting(occurrenceId(day), 1, {
            kind: "occurrence",
            startsAt: DateTime.makeUnsafe(`2026-12-0${3 + day}T10:00:00.000Z`),
            endsAt: DateTime.makeUnsafe(`2026-12-0${3 + day}T10:30:00.000Z`),
          }),
        ),
      },
      (service, planning) =>
        Effect.gen(function* () {
          yield* service.syncFromCalendar([1, 2, 3].map(occurrenceId));

          assert.deepStrictEqual(
            (yield* writtenPlans(planning))
              .map(({ scheduledFor }) => scheduledFor ?? "")
              .toSorted((left, right) => left.localeCompare(right)),
            ["2026-12-04T09:59:00.000Z", "2026-12-05T09:59:00.000Z", "2026-12-06T09:59:00.000Z"],
          );
        }),
    ),
  );

  it.effect("reads again and writes once when another planner wrote first", () =>
    withPlanning(
      { groups: [teamsMeeting(occurrenceId(1), 1)], staleWrites: 1 },
      (service, planning) =>
        Effect.gen(function* () {
          yield* service.syncFromCalendar([occurrenceId(1)]);

          assert.strictEqual((yield* Ref.get(planning.writes)).length, 1);
        }),
    ),
  );

  it.effect("fails for the queue to retry when the plan is overwritten twice", () =>
    withPlanning(
      { groups: [teamsMeeting(occurrenceId(1), 1)], staleWrites: 2 },
      (service, planning) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(service.syncFromCalendar([occurrenceId(1)]));

          assert.strictEqual(error._tag, "MeetingPlanConflictError");
          assert.deepStrictEqual(yield* Ref.get(planning.writes), []);
        }),
    ),
  );

  it.effect("leaves a Meeting alone once its Notetaker recorded", () =>
    withPlanning(
      {
        groups: [teamsMeeting(occurrenceId(1), 2, { cancelled: true })],
        store: () => ({
          loadCalendarPlan: () =>
            Effect.succeedSome({
              version: 1,
              basis: { calendarRevision: 1, organizationVersion: 4 },
              meeting: Option.some({
                meetingId,
                ownerId: ana.id,
                startsAt: at("10:00"),
                endsAt: at("10:30"),
                link: MeetingLink.make(teamsJoinUrl),
                standing: "attend" as const,
                notetakerName: "Lucja Nowak Notetaker",
                chatMessage: "Recording a transcript for Łucja Nowak",
                latestBotSession: Option.some({
                  id: firstSessionId,
                  state: "recording" as const,
                  reason: "admitted" as const,
                  recordingStartedAt: Option.some(at("10:01")),
                }),
              }),
            }),
        }),
      },
      (service, planning) =>
        Effect.gen(function* () {
          yield* service.syncFromCalendar([occurrenceId(1)]);

          assert.deepStrictEqual(yield* Ref.get(planning.writes), []);
        }),
    ),
  );
});

describe("MeetingsService.syncStale", () => {
  it.effect("replans only what changed since it was planned", () =>
    withPlanning(
      { groups: [1, 2, 3].map((day) => teamsMeeting(occurrenceId(day), 1)) },
      (service, planning) =>
        Effect.gen(function* () {
          yield* service.syncFromCalendar([occurrenceId(1), occurrenceId(2)]);
          yield* Ref.update(
            planning.groups,
            (groups) =>
              new Map([
                ...groups,
                [
                  occurrenceId(2),
                  teamsMeeting(occurrenceId(2), 2, { startsAt: at("11:00"), endsAt: at("11:30") }),
                ],
              ]),
          );
          yield* Ref.set(planning.writes, []);

          const planned = yield* service.syncStale;

          assert.strictEqual(planned, 2);
          assert.deepStrictEqual(
            (yield* Ref.get(planning.writes)).map((write) => write.iCalUId).toSorted(),
            [occurrenceId(2), occurrenceId(3)],
          );
        }),
    ),
  );

  it.effect("replans every Meeting after the Organization changed", () =>
    withPlanning({ groups: [teamsMeeting(occurrenceId(1), 1)] }, (service, planning) =>
      Effect.gen(function* () {
        yield* service.syncFromCalendar([occurrenceId(1)]);
        yield* Ref.set(planning.organizationVersion, 5);

        assert.strictEqual(yield* service.syncStale, 1);
        assert.strictEqual((yield* Ref.get(planning.writes)).length, 2);
      }),
    ),
  );
});

describe("MeetingsService.checkBeforeJoin", () => {
  it.effect("fetches the copies fresh, replans and wakes nobody", () =>
    withPlanning({ groups: [teamsMeeting(occurrenceId(1), 1)] }, (service, planning, mailbox) =>
      Effect.gen(function* () {
        yield* service.syncFromCalendar([occurrenceId(1)]);
        yield* Ref.set(mailbox.sent, []);
        yield* Ref.set(
          planning.groups,
          new Map([[occurrenceId(1), teamsMeeting(occurrenceId(1), 2, { cancelled: true })]]),
        );

        yield* service.checkBeforeJoin(occurrenceId(1));

        assert.deepStrictEqual(yield* Ref.get(planning.refreshed), [occurrenceId(1)]);
        assert.deepStrictEqual(
          (yield* writtenPlans(planning)).map(({ plan }) => plan),
          ["user-ana attend Lucja Nowak Notetaker", "user-ana cancelled Lucja Nowak Notetaker"],
        );
        assert.deepStrictEqual(yield* Ref.get(mailbox.sent), []);
      }),
    ),
  );

  it.effect("fails without replanning when the calendar cannot be read", () =>
    withPlanning({ groups: [teamsMeeting(occurrenceId(1), 1)] }, (service, planning) =>
      Effect.gen(function* () {
        yield* Ref.set(planning.calendarDown, true);

        const error = yield* Effect.flip(service.checkBeforeJoin(occurrenceId(1)));

        assert.strictEqual(error._tag, "CalendarUnavailableError");
        assert.deepStrictEqual(yield* Ref.get(planning.writes), []);
      }),
    ),
  );
});

const calendarMeetingRecord = (
  botSessions: ReadonlyArray<BotSessionWithHistory>,
): MeetingRecord => ({
  ...meeting(botSessions),
  calendar: Option.some({
    iCalUId: occurrenceId(1),
    title: Option.some("Roadmap review"),
    standing: "attend",
  }),
});

const refusal = (
  skip: Effect.Effect<
    unknown,
    MeetingNotFoundError | NotMeetingOwnerError | MeetingNotSkippableError
  >,
) =>
  skip.pipe(
    Effect.as("skipped"),
    Effect.catchTag("MeetingNotSkippableError", (error) => Effect.succeed(error.reason)),
  );

describe("MeetingsService.skipMeeting", () => {
  const scheduled = botSession(firstSessionId, "scheduled", "09:59", [
    entry(1, "08:00", "scheduled", "calendar_scheduled"),
  ]);

  it.effect("records the Owner's Skip, replans and wakes the Bot Session", () =>
    withPlanning(
      {
        groups: [teamsMeeting(occurrenceId(1), 1)],
        store: () => findsOnly(calendarMeetingRecord([scheduled])),
      },
      (service, planning, mailbox) =>
        Effect.gen(function* () {
          yield* service.syncFromCalendar([occurrenceId(1)]);

          const skipped = yield* service.skipMeeting(ana.id, meetingId);

          assert.strictEqual(skipped.id, meetingId);
          assert.deepStrictEqual(
            (yield* writtenPlans(planning)).map(({ plan }) => plan),
            ["user-ana attend Lucja Nowak Notetaker", "user-ana skipped Lucja Nowak Notetaker"],
          );
          assert.deepStrictEqual(yield* Ref.get(mailbox.sent), [
            `Wake:${sessionFor(occurrenceId(1))}`,
            `Wake:${sessionFor(occurrenceId(1))}`,
          ]);
        }),
    ),
  );

  it.effect("refuses an Ad-hoc Meeting", () =>
    withPlanning({ groups: [], store: () => findsOnly(meeting([])) }, (service) =>
      Effect.gen(function* () {
        assert.strictEqual(yield* refusal(service.skipMeeting(ana.id, meetingId)), "ad_hoc");
      }),
    ),
  );

  it.effect("refuses a Meeting whose Notetaker already joined", () =>
    withPlanning(
      {
        groups: [],
        store: () =>
          findsOnly(
            calendarMeetingRecord([{ ...recording, recordingStartedAt: Option.some(at("09:42")) }]),
          ),
      },
      (service) =>
        Effect.gen(function* () {
          assert.strictEqual(
            yield* refusal(service.skipMeeting(ana.id, meetingId)),
            "already_joined",
          );
        }),
    ),
  );

  it.effect("hides another Member's Meeting", () =>
    withPlanning(
      { groups: [], store: () => findsOnly(calendarMeetingRecord([scheduled])) },
      (service) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(service.skipMeeting(ben.id, meetingId));

          assert.strictEqual(error._tag, "MeetingNotFoundError");
        }),
    ),
  );
});

describe("MeetingsService.setMyBotPolicy", () => {
  it.effect("saves the choice and replans the Member's Meetings before it returns", () =>
    withPlanning({ groups: [teamsMeeting(occurrenceId(1), 1)] }, (service, planning, mailbox) =>
      Effect.gen(function* () {
        yield* service.syncFromCalendar([occurrenceId(1)]);

        const chosen = yield* service.setMyBotPolicy(ana, "none");

        assert.deepStrictEqual([chosen.botPolicy, chosen.chosen], ["none", "none"]);
        assert.deepStrictEqual(
          (yield* writtenPlans(planning)).map(({ plan }) => plan),
          ["user-ana attend Lucja Nowak Notetaker", "user-ana bot_policy Lucja Nowak Notetaker"],
        );
        assert.strictEqual((yield* Ref.get(mailbox.sent)).length, 2);
      }),
    ),
  );

  it.effect("goes back to the Organization's Default Bot Policy", () =>
    withPlanning({ groups: [], policies: new Map([[ana.id, "none"]]) }, (service, planning) =>
      Effect.gen(function* () {
        const chosen = yield* service.setMyBotPolicy(ana, "organization_default");

        assert.deepStrictEqual([chosen.botPolicy, chosen.chosen], ["all", "organization_default"]);
        assert.isFalse((yield* Ref.get(planning.policies)).has(ana.id));
      }),
    ),
  );

  it.effect("refuses someone who is not a Member", () =>
    withPlanning({ groups: [] }, (service, planning) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(service.setMyBotPolicy(outsider, "none"));

        assert.strictEqual(error._tag, "NotAMemberError");
        assert.strictEqual((yield* Ref.get(planning.policies)).size, 0);
      }),
    ),
  );
});

describe("MeetingsService.listMembers", () => {
  it.effect("shows every Member's Bot Policy and calendar", () =>
    withPlanning({ groups: [], policies: new Map([[ben.id, "organized_by_me"]]) }, (service) =>
      Effect.gen(function* () {
        const members = yield* service.listMembers(ana);

        assert.deepStrictEqual(
          members.map((member) => [
            member.userId,
            member.admin,
            member.botPolicy,
            member.botPolicyChosen,
            member.calendar.state,
          ]),
          [
            [ana.id, true, "all", false, "current"],
            [ben.id, false, "organized_by_me", true, "starting"],
          ],
        );
      }),
    ),
  );

  it.effect("refuses a Member who is not an Admin", () =>
    withPlanning({ groups: [] }, (service) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(service.listMembers(ben));

        assert.strictEqual(error._tag, "NotAnAdminError");
      }),
    ),
  );
});

describe("MeetingsService.deletable", () => {
  const ended = (ownerId: UserId, endsAt: Option.Option<DateTime.Utc> = Option.none()) => ({
    meetingId,
    ownerId,
    endsAt,
    botSessions: [
      { id: firstSessionId, state: "not_admitted" as const },
      { id: secondSessionId, state: "done" as const },
    ],
  });

  const deletion = (
    target: DeletionTarget,
    readers: ReadonlyArray<UserId> = [],
  ): Partial<MeetingStoreApi> => ({
    findDeletionTarget: (id) =>
      Effect.succeed(id === meetingId ? Option.some(target) : Option.none()),
    findMeeting: (reader) =>
      Effect.succeed(readers.includes(reader) ? Option.some(meeting([])) : Option.none()),
  });

  const deletableBy = (store: Partial<MeetingStoreApi>, userId: UserId) =>
    withPlanning({ groups: [], store: () => store }, (service) =>
      service.deletable(userId, meetingId),
    );

  const reasonOf = (error: NotMeetingOwnerOrAdminError | MeetingNotDeletableError) =>
    Predicate.isTagged(error, "MeetingNotDeletableError") ? error.reason : error._tag;

  it.effect("gives the Owner every Bot Session of their ended Meeting", () =>
    Effect.gen(function* () {
      const found = yield* deletableBy(deletion(ended(ben.id)), ben.id);

      assert.deepStrictEqual(
        found,
        Option.some({ meetingId, botSessionIds: [firstSessionId, secondSessionId] }),
      );
    }),
  );

  it.effect("lets an Admin delete a Meeting they cannot read", () =>
    Effect.gen(function* () {
      const found = yield* deletableBy(deletion(ended(ben.id)), ana.id);

      assert.isTrue(Option.isSome(found));
    }),
  );

  it.effect("refuses a Member who reads the Meeting but neither owns it nor is an Admin", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(deletableBy(deletion(ended(ana.id), [ben.id]), ben.id));

      assert.strictEqual(reasonOf(error), "NotMeetingOwnerOrAdminError");
    }),
  );

  it.effect("finds nothing for a Member without Access, a non-Member or a missing Meeting", () =>
    Effect.gen(function* () {
      const hidden = yield* deletableBy(deletion(ended(ana.id)), ben.id);
      const outside = yield* deletableBy(deletion(ended(outsider.id)), outsider.id);

      const missing = yield* deletableBy({ findDeletionTarget: () => Effect.succeedNone }, ana.id);

      assert.deepStrictEqual([hidden, outside, missing].map(Option.isNone), [true, true, true]);
    }),
  );

  it.effect("refuses while a Bot Session is active and before a calendar Meeting ends", () =>
    Effect.gen(function* () {
      const attended = yield* Effect.flip(
        deletableBy(
          deletion({
            ...ended(ana.id),
            botSessions: [{ id: secondSessionId, state: "processing" }],
          }),
          ana.id,
        ),
      );

      const upcoming = yield* Effect.flip(
        deletableBy(deletion(ended(ana.id, Option.some(at("10:30")))), ana.id),
      );

      assert.deepStrictEqual(
        [reasonOf(attended), reasonOf(upcoming)],
        ["notetaker_active", "not_ended"],
      );
    }),
  );
});

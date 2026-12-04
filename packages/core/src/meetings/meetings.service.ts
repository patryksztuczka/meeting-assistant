import { CalendarSyncStatus } from "@meeting-assistant/domain/calendar/calendar-sync-status";
import type { User, UserId } from "@meeting-assistant/domain/identity/user";
import {
  BotSessionView,
  HistoryEntry,
  Meeting,
  MeetingSummary,
  platformOf,
} from "@meeting-assistant/domain/meetings/meeting";
import type {
  BotSessionId,
  BotSessionState,
  HistoryReason,
  MeetingId,
  MeetingLink,
  MeetingRangeInput,
  MeetingSource,
} from "@meeting-assistant/domain/meetings/meeting";
import {
  BotNotCancellableError,
  BotSessionUnreachableError,
  MeetingNotFoundError,
} from "@meeting-assistant/domain/meetings/meeting.errors";
import { MeetingNotSkippableError } from "@meeting-assistant/domain/meetings/meeting.errors";
import { MemberOverview, MyBotPolicy } from "@meeting-assistant/domain/meetings/members";
import type { BotPolicyChoice } from "@meeting-assistant/domain/meetings/members";
import type {
  NotAMemberError,
  NotAnAdminError,
} from "@meeting-assistant/domain/organization/organization.errors";
import { Array as Arr, Context, DateTime, Duration, Effect, Layer, Option } from "effect";

import { CalendarService } from "../calendar/index.ts";
import type {
  CalendarEventGroup,
  CalendarUnavailableError,
  ICalUId,
  TimeWindow,
} from "../calendar/index.ts";
import { OrganizationService, leaveRulesOf, lobbyTimeoutOf } from "../organization/index.ts";
import type { OrganizationSnapshot } from "../organization/index.ts";
import { BotPolicyStore } from "./bot-policy.store.ts";
import { BotSessionMessage, isCancellable } from "./bot-session-machine.ts";
import type { TranscriptionOutcome } from "./bot-session-machine.ts";
import { BotSessionMailbox } from "./bot-session-mailbox.ts";
import { botSessionTiming } from "./bot-session-timing.ts";
import { CalendarPlan } from "./calendar-plan.ts";
import {
  isApplied,
  isFrozen,
  membersInvolved,
  needsBotSession,
  planMeeting,
} from "./calendar-planning.ts";
import { adHocReuseSince } from "./meeting-link.ts";
import { meetingRange } from "./meeting-range.ts";
import { MeetingStore } from "./meeting.store.ts";
import type { BotSessionWithHistory, LatestBotSession, MeetingRecord } from "./meeting.store.ts";
import { MeetingPlanConflictError } from "./meetings.errors.ts";
import type {
  BotSessionUnavailableError,
  RecordingReadError,
  RecordingWriteError,
} from "./meetings.errors.ts";
import { notetakerChatMessage, notetakerName } from "./notetaker-name.ts";
import { RecordingArchive } from "./recording-archive.ts";
import type { Recording } from "./recording-archive.ts";
import { historyText } from "./state-history-text.ts";

export interface BotSessionSnapshot {
  readonly meetingId: MeetingId;
  readonly state: BotSessionState;
  readonly recordingStartedAt: Option.Option<DateTime.Utc>;
}

export interface MeetingAccess {
  readonly meetingId: MeetingId;
  readonly latestBotSession: Option.Option<LatestBotSession>;
}

export interface MeetingsServiceApi {
  readonly sendBot: (owner: User, link: MeetingLink) => Effect.Effect<Meeting>;
  readonly cancelBot: (
    userId: UserId,
    id: MeetingId,
  ) => Effect.Effect<
    Meeting,
    MeetingNotFoundError | BotNotCancellableError | BotSessionUnreachableError
  >;
  readonly getMeeting: (
    userId: UserId,
    id: MeetingId,
  ) => Effect.Effect<Meeting, MeetingNotFoundError>;
  readonly listMeetings: (
    userId: UserId,
    range: MeetingRangeInput,
  ) => Effect.Effect<ReadonlyArray<MeetingSummary>>;
  readonly requireAccess: (
    userId: UserId,
    id: MeetingId,
  ) => Effect.Effect<MeetingAccess, MeetingNotFoundError>;
  readonly readBotSession: (id: BotSessionId) => Effect.Effect<Option.Option<BotSessionSnapshot>>;
  readonly readRecording: (id: BotSessionId) => Effect.Effect<Recording, RecordingReadError>;
  readonly discardCancelledRecording: (
    id: BotSessionId,
  ) => Effect.Effect<void, RecordingWriteError>;
  readonly reportTranscription: (
    id: BotSessionId,
    outcome: TranscriptionOutcome,
  ) => Effect.Effect<void, BotSessionUnavailableError>;
  readonly wakeOverdue: Effect.Effect<number>;
  readonly syncFromCalendar: (
    iCalUIds: ReadonlyArray<ICalUId>,
  ) => Effect.Effect<void, MeetingPlanConflictError>;
  readonly syncStale: Effect.Effect<number>;
  readonly checkBeforeJoin: (
    iCalUId: ICalUId,
  ) => Effect.Effect<void, CalendarUnavailableError | MeetingPlanConflictError>;
  readonly skipMeeting: (
    userId: UserId,
    id: MeetingId,
  ) => Effect.Effect<Meeting, MeetingNotFoundError | MeetingNotSkippableError>;
  readonly setMyBotPolicy: (
    user: User,
    choice: BotPolicyChoice,
  ) => Effect.Effect<MyBotPolicy, NotAMemberError>;
  readonly listMembers: (
    user: User,
  ) => Effect.Effect<ReadonlyArray<MemberOverview>, NotAnAdminError>;
}

const WAKE_CONCURRENCY = 4;

const PLAN_CONCURRENCY = 4;

const PLANNING_HORIZON = Duration.days(14);

const earliestStartOf = (group: CalendarEventGroup): Option.Option<DateTime.Utc> =>
  Arr.head(
    Arr.sort(
      group.copies.map((copy) => copy.startsAt),
      DateTime.Order,
    ),
  );

const NOTHING_SENT = "No Notetaker has been sent to this meeting.";

const newestFirst = (
  sessions: ReadonlyArray<BotSessionWithHistory>,
): ReadonlyArray<BotSessionWithHistory> =>
  sessions.toSorted(
    (left, right) =>
      DateTime.toEpochMillis(right.createdAt) - DateTime.toEpochMillis(left.createdAt),
  );

const latestOf = (record: MeetingRecord): Option.Option<BotSessionWithHistory> =>
  Option.fromUndefinedOr(newestFirst(record.botSessions)[0]);

const historyOf = (session: BotSessionWithHistory) =>
  session.history.toSorted((left, right) => left.version - right.version);

const lastEntryOf = (session: BotSessionWithHistory) =>
  Option.fromUndefinedOr(historyOf(session).at(-1));

const sessionSentence = (session: BotSessionWithHistory): string =>
  Option.match(lastEntryOf(session), {
    onNone: () =>
      historyText({ state: session.state, reason: "sent", detail: Option.none() }, session.rules),
    onSome: (entry) => historyText(entry, session.rules),
  });

const summaryOf = (record: MeetingRecord): string =>
  Option.match(latestOf(record), { onNone: () => NOTHING_SENT, onSome: sessionSentence });

const sourceOf = (record: MeetingRecord): MeetingSource =>
  Option.isSome(record.calendar) ? "calendar" : "ad_hoc";

const titleOf = (record: MeetingRecord): string | null =>
  Option.getOrNull(Option.flatMap(record.calendar, (calendar) => calendar.title));

const toView = (session: BotSessionWithHistory): BotSessionView =>
  new BotSessionView({
    id: session.id,
    state: session.state,
    notetakerName: session.notetakerName,
    scheduledFor: session.scheduledFor,
    recordingStartedAt: Option.getOrNull(session.recordingStartedAt),
    endedAt: Option.getOrNull(session.endedAt),
    history: historyOf(session).map(
      (entry) =>
        new HistoryEntry({
          at: entry.at,
          state: entry.state,
          reason: entry.reason,
          text: historyText(entry, session.rules),
        }),
    ),
  });

const toMeeting = (record: MeetingRecord): Meeting =>
  new Meeting({
    id: record.id,
    source: sourceOf(record),
    title: titleOf(record),
    link: record.link,
    platform: record.platform,
    startsAt: record.startsAt,
    endsAt: Option.getOrNull(record.endsAt),
    ownerId: record.ownerId,
    botSessions: newestFirst(record.botSessions).map(toView),
    summary: summaryOf(record),
  });

const horizonFrom = (now: DateTime.Utc): TimeWindow => ({
  from: now,
  to: DateTime.addDuration(now, PLANNING_HORIZON),
});

const calendarStatusBefore = (organization: OrganizationSnapshot): CalendarSyncStatus =>
  new CalendarSyncStatus({
    state: Option.isSome(organization.connection) ? "starting" : "waiting_for_connection",
    changeNotifications: false,
    lastSyncedAt: null,
    detail: null,
  });

const toSummary = (record: MeetingRecord): MeetingSummary =>
  new MeetingSummary({
    id: record.id,
    source: sourceOf(record),
    title: titleOf(record),
    platform: record.platform,
    startsAt: record.startsAt,
    state: Option.getOrNull(Option.map(latestOf(record), (session) => session.state)),
    summary: summaryOf(record),
  });

export class MeetingsService extends Context.Service<MeetingsService, MeetingsServiceApi>()(
  "meeting-assistant/core/meetings/MeetingsService",
  {
    make: Effect.gen(function* () {
      const store = yield* MeetingStore;
      const mailbox = yield* BotSessionMailbox;
      const archive = yield* RecordingArchive;
      const organization = yield* OrganizationService;
      const calendar = yield* CalendarService;
      const botPolicies = yield* BotPolicyStore;

      const findOwned = Effect.fnUntraced(function* (userId: UserId, id: MeetingId) {
        const found = yield* store.findMeeting(userId, id);

        if (Option.isNone(found)) {
          return yield* new MeetingNotFoundError({ meetingId: id });
        }

        return found.value;
      });

      const wake = (botSessionId: BotSessionId) =>
        mailbox.send(botSessionId, BotSessionMessage.cases.Wake.make({}));

      const wakeReplanned = (woken: Option.Option<BotSessionId>) =>
        Option.match(woken, {
          onNone: () => Effect.void,
          onSome: (botSessionId) =>
            wake(botSessionId).pipe(
              Effect.catchTag("BotSessionUnavailableError", (error) =>
                Effect.logWarning(
                  "Replanned Bot Session did not answer the wake; it reads its Meeting at its next wake",
                  error,
                ),
              ),
            ),
        });

      const planOnce = Effect.fnUntraced(function* (iCalUId: ICalUId) {
        const state = yield* store.loadCalendarPlan(iCalUId);
        const stored = Option.flatMap(state, (found) => found.meeting);

        if (Option.exists(stored, isFrozen)) {
          return Option.none<BotSessionId>();
        }

        const [groups, snapshot, skips] = yield* Effect.all(
          [calendar.groups([iCalUId]), organization.snapshot, store.skipsOf([iCalUId])],
          { concurrency: "unbounded" },
        );

        const group = groups.find((found) => found.iCalUId === iCalUId) ?? {
          iCalUId,
          revision: 0,
          copies: [],
        };

        const policies = yield* botPolicies.of(membersInvolved(group, snapshot));
        const now = yield* DateTime.now;

        const plan = planMeeting({
          group,
          organization: snapshot,
          botPolicies: policies,
          skippedBy: skips.get(iCalUId) ?? new Set(),
        });

        const basis = {
          calendarRevision: group.revision,
          organizationVersion: snapshot.version,
        };

        const newBotSession =
          CalendarPlan.guards.CalendarMeeting(plan) && needsBotSession(plan, stored, now)
            ? Option.some({
                scheduledFor: DateTime.subtractDuration(plan.startsAt, botSessionTiming.joinLead),
                rules: {
                  lobbyTimeout: lobbyTimeoutOf(snapshot.policy),
                  leaveRules: leaveRulesOf(snapshot.policy),
                },
              })
            : Option.none();

        if (Option.isNone(newBotSession) && isApplied(state, basis, plan)) {
          return Option.none<BotSessionId>();
        }

        const applied = yield* store.applyCalendarPlan({
          iCalUId,
          expectedVersion: Option.map(state, (found) => found.version),
          basis,
          plan,
          startsAt: CalendarPlan.guards.CalendarMeeting(plan)
            ? Option.some(plan.startsAt)
            : earliestStartOf(group),
          newBotSession,
          at: now,
        });

        return applied === "stale" ? applied : applied.wake;
      });

      const planOne = Effect.fnUntraced(function* (iCalUId: ICalUId) {
        const first = yield* planOnce(iCalUId);

        if (first !== "stale") {
          return first;
        }

        const second = yield* planOnce(iCalUId);

        if (second === "stale") {
          return yield* new MeetingPlanConflictError({ iCalUId });
        }

        return second;
      });

      const planAndWake = (iCalUId: ICalUId) => Effect.flatMap(planOne(iCalUId), wakeReplanned);

      const planAndWakeOrLog = (iCalUId: ICalUId) =>
        planAndWake(iCalUId).pipe(
          Effect.as(1),
          Effect.catchTag("MeetingPlanConflictError", (error) =>
            Effect.as(
              Effect.logWarning(
                "Meeting not replanned after two conflicting writes; the next sweep or Pre-join check plans it",
                error,
              ),
              0,
            ),
          ),
        );

      const sendBot = Effect.fn("MeetingsService.sendBot")(function* (
        owner: User,
        link: MeetingLink,
      ) {
        const { policy } = yield* organization.snapshot;
        const now = yield* DateTime.now;

        const sent = yield* store.sendAdHoc({
          ownerId: owner.id,
          link,
          platform: platformOf(link),
          sentAt: now,
          reuseSince: adHocReuseSince(now),
          notetakerName: notetakerName(policy.notetakerNameTemplate, owner.name),
          chatMessage: notetakerChatMessage(owner.name),
          rules: { lobbyTimeout: lobbyTimeoutOf(policy), leaveRules: leaveRulesOf(policy) },
        });

        yield* wake(sent.botSessionId).pipe(
          Effect.catchTag("BotSessionUnavailableError", (error) =>
            Effect.logWarning("Notetaker sent but not woken; the sweep wakes it again", error),
          ),
        );

        const stored = yield* store.findMeeting(owner.id, sent.meetingId);

        return toMeeting(yield* Effect.orDie(Effect.fromOption(stored)));
      });

      const cancelBot = Effect.fn("MeetingsService.cancelBot")(function* (
        userId: UserId,
        id: MeetingId,
      ) {
        const record = yield* findOwned(userId, id);
        const latest = latestOf(record);

        if (Option.isNone(latest) || latest.value.state === "cancelled") {
          return toMeeting(record);
        }

        const { state, id: botSessionId } = latest.value;

        if (!isCancellable(state)) {
          return yield* new BotNotCancellableError({ meetingId: id, state });
        }

        yield* mailbox
          .send(botSessionId, BotSessionMessage.cases.Cancel.make({ by: userId }))
          .pipe(Effect.mapError(() => new BotSessionUnreachableError({ meetingId: id })));

        return toMeeting(yield* findOwned(userId, id));
      });

      const getMeeting = Effect.fn("MeetingsService.getMeeting")(function* (
        userId: UserId,
        id: MeetingId,
      ) {
        return toMeeting(yield* findOwned(userId, id));
      });

      const listMeetings = Effect.fn("MeetingsService.listMeetings")(function* (
        userId: UserId,
        input: MeetingRangeInput,
      ) {
        const now = yield* DateTime.now;
        const records = yield* store.listMeetings(userId, meetingRange(input, now));

        return records.map(toSummary);
      });

      const requireAccess = Effect.fn("MeetingsService.requireAccess")(function* (
        userId: UserId,
        id: MeetingId,
      ) {
        const record = yield* findOwned(userId, id);

        return {
          meetingId: record.id,
          latestBotSession: Option.map(latestOf(record), (session) => ({
            id: session.id,
            state: session.state,
            reason: Option.match(lastEntryOf(session), {
              onNone: (): HistoryReason => "sent",
              onSome: (entry) => entry.reason,
            }),
          })),
        };
      });

      const readBotSession = Effect.fn("MeetingsService.readBotSession")(function* (
        id: BotSessionId,
      ) {
        const session = yield* store.loadBotSession(id);

        return Option.map(
          session,
          ({ meetingId, state, recordingStartedAt }): BotSessionSnapshot => ({
            meetingId,
            state,
            recordingStartedAt,
          }),
        );
      });

      const discardCancelledRecording = Effect.fn("MeetingsService.discardCancelledRecording")(
        function* (id: BotSessionId) {
          const session = yield* store.loadBotSession(id);

          if (!Option.exists(session, ({ state }) => state === "cancelled")) {
            return yield* Effect.logWarning("Recording kept: its Bot Session was not cancelled", {
              botSessionId: id,
              state: Option.getOrNull(Option.map(session, ({ state }) => state)),
            });
          }

          yield* archive.remove(id);
        },
      );

      const readRecording = Effect.fn("MeetingsService.readRecording")(function* (
        id: BotSessionId,
      ) {
        return yield* archive.read(id);
      });

      const reportTranscription = Effect.fn("MeetingsService.reportTranscription")(function* (
        id: BotSessionId,
        outcome: TranscriptionOutcome,
      ) {
        yield* mailbox.send(id, BotSessionMessage.cases.TranscriptionFinished.make({ outcome }));
      });

      const wakeOverdue = Effect.gen(function* () {
        const now = yield* DateTime.now;
        const overdue = yield* store.findOverdue(now);

        const woken = yield* Effect.forEach(
          overdue,
          (botSessionId) =>
            wake(botSessionId).pipe(
              Effect.as(1),
              Effect.catchTag("BotSessionUnavailableError", (error) =>
                Effect.as(
                  Effect.logWarning("Overdue Bot Session did not answer the wake", error),
                  0,
                ),
              ),
            ),
          { concurrency: WAKE_CONCURRENCY },
        );

        return woken.reduce((total, count) => total + count, 0);
      }).pipe(Effect.withSpan("MeetingsService.wakeOverdue"));

      const syncFromCalendar = Effect.fn("MeetingsService.syncFromCalendar")(function* (
        iCalUIds: ReadonlyArray<ICalUId>,
      ) {
        yield* Effect.forEach(new Set(iCalUIds), planAndWake, {
          concurrency: PLAN_CONCURRENCY,
          discard: true,
        });
      });

      const syncStale = Effect.gen(function* () {
        const now = yield* DateTime.now;
        const window = horizonFrom(now);

        const [revisions, bases, snapshot] = yield* Effect.all(
          [calendar.revisions(window), store.planBases(window), organization.snapshot],
          { concurrency: "unbounded" },
        );

        const plannedFrom = new Map(bases.map((base) => [base.iCalUId, base]));
        const current = new Set(revisions.map((revision) => revision.iCalUId));

        const changed = revisions
          .filter(({ iCalUId, revision }) => {
            const base = plannedFrom.get(iCalUId);

            return (
              base === undefined ||
              base.calendarRevision !== revision ||
              base.organizationVersion !== snapshot.version
            );
          })
          .map(({ iCalUId }) => iCalUId);

        const gone = bases
          .filter(({ iCalUId }) => !current.has(iCalUId))
          .map(({ iCalUId }) => iCalUId);

        const planned = yield* Effect.forEach([...changed, ...gone], planAndWakeOrLog, {
          concurrency: PLAN_CONCURRENCY,
        });

        return planned.reduce((total, count) => total + count, 0);
      }).pipe(Effect.withSpan("MeetingsService.syncStale"));

      const checkBeforeJoin = Effect.fn("MeetingsService.checkBeforeJoin")(function* (
        iCalUId: ICalUId,
      ) {
        yield* calendar.refreshGroup(iCalUId);
        yield* planOne(iCalUId);
      });

      const skipMeeting = Effect.fn("MeetingsService.skipMeeting")(function* (
        userId: UserId,
        id: MeetingId,
      ) {
        const record = yield* findOwned(userId, id);

        if (Option.isNone(record.calendar)) {
          return yield* new MeetingNotSkippableError({ meetingId: id, reason: "ad_hoc" });
        }

        const joined = Option.exists(latestOf(record), (session) =>
          Option.isSome(session.recordingStartedAt),
        );

        if (joined) {
          return yield* new MeetingNotSkippableError({ meetingId: id, reason: "already_joined" });
        }

        yield* store.skip(id, userId, yield* DateTime.now);
        yield* planAndWakeOrLog(record.calendar.value.iCalUId);

        return toMeeting(yield* findOwned(userId, id));
      });

      const setMyBotPolicy = Effect.fn("MeetingsService.setMyBotPolicy")(function* (
        user: User,
        choice: BotPolicyChoice,
      ) {
        yield* organization.requireMember(user);

        const now = yield* DateTime.now;
        const own = choice === "organization_default" ? Option.none() : Option.some(choice);

        yield* botPolicies.set(user.id, own, now);

        const owned = yield* store.upcomingCalendarMeetingsOf(user.id, horizonFrom(now));

        yield* Effect.forEach(owned, planAndWakeOrLog, {
          concurrency: PLAN_CONCURRENCY,
          discard: true,
        });

        const { policy } = yield* organization.snapshot;

        return new MyBotPolicy({
          botPolicy: Option.getOrElse(own, () => policy.defaultBotPolicy),
          chosen: choice,
        });
      });

      const listMembers = Effect.fn("MeetingsService.listMembers")(function* (user: User) {
        yield* organization.requireAdmin(user, "list Members");

        const snapshot = yield* organization.snapshot;
        const memberIds = snapshot.members.map((member) => member.userId);

        const [policies, statuses] = yield* Effect.all(
          [botPolicies.of(memberIds), calendar.statusOf(memberIds)],
          { concurrency: "unbounded" },
        );

        return snapshot.members.map((member) => {
          const own = Option.fromUndefinedOr(policies.get(member.userId));

          return new MemberOverview({
            userId: member.userId,
            name: member.name,
            email: member.email,
            admin: member.isAdmin,
            botPolicy: Option.getOrElse(own, () => snapshot.policy.defaultBotPolicy),
            botPolicyChosen: Option.isSome(own),
            calendar: statuses.get(member.userId) ?? calendarStatusBefore(snapshot),
          });
        });
      });

      return {
        sendBot,
        cancelBot,
        getMeeting,
        listMeetings,
        requireAccess,
        readBotSession,
        readRecording,
        discardCancelledRecording,
        reportTranscription,
        wakeOverdue,
        syncFromCalendar,
        syncStale,
        checkBeforeJoin,
        skipMeeting,
        setMyBotPolicy,
        listMembers,
      };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make);
}

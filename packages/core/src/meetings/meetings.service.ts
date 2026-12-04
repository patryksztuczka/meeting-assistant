import { CalendarSyncStatus } from "@meeting-assistant/domain/calendar/calendar-sync-status";
import type { User, UserId } from "@meeting-assistant/domain/identity/user";
import {
  BotSessionView,
  HistoryEntry,
  Meeting,
  MeetingSummary,
  Share,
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
  MeetingNotDeletableError,
  MeetingNotFoundError,
  NoMemberWithEmailError,
  NotMeetingOwnerError,
  NotMeetingOwnerOrAdminError,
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
import type { MemberRecord, OrganizationSnapshot } from "../organization/index.ts";
import { BotPolicyStore } from "./bot-policy.store.ts";
import { BotSessionMessage, isCancellable, isEnded } from "./bot-session-machine.ts";
import type { TranscriptionOutcome } from "./bot-session-machine.ts";
import { BotSessionMailbox } from "./bot-session-mailbox.ts";
import { botSessionTiming } from "./bot-session-timing.ts";
import { CalendarPlan } from "./calendar-plan.ts";
import {
  addressBook,
  isApplied,
  isFrozen,
  membersInvolved,
  needsBotSession,
  planMeeting,
} from "./calendar-planning.ts";
import { adHocReuseSince } from "./meeting-link.ts";
import { meetingRange } from "./meeting-range.ts";
import { MeetingStore } from "./meeting.store.ts";
import type {
  BotSessionWithHistory,
  DeletionTarget,
  LatestBotSession,
  MeetingRecord,
  MeetingRemoval,
  RecordedMeeting,
} from "./meeting.store.ts";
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

export interface DeletableMeeting {
  readonly meetingId: MeetingId;
  readonly botSessionIds: ReadonlyArray<BotSessionId>;
}

export interface MeetingsServiceApi {
  readonly sendBot: (owner: User, link: MeetingLink) => Effect.Effect<Meeting, NotAMemberError>;
  readonly cancelBot: (
    userId: UserId,
    id: MeetingId,
  ) => Effect.Effect<
    Meeting,
    | MeetingNotFoundError
    | NotMeetingOwnerError
    | BotNotCancellableError
    | BotSessionUnreachableError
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
  readonly listRecordedMeetings: (userId: UserId) => Effect.Effect<ReadonlyArray<RecordedMeeting>>;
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
  ) => Effect.Effect<
    Meeting,
    MeetingNotFoundError | NotMeetingOwnerError | MeetingNotSkippableError
  >;
  readonly shareMeeting: (
    userId: UserId,
    id: MeetingId,
    memberEmail: string,
  ) => Effect.Effect<Meeting, MeetingNotFoundError | NotMeetingOwnerError | NoMemberWithEmailError>;
  readonly unshareMeeting: (
    userId: UserId,
    id: MeetingId,
    memberEmail: string,
  ) => Effect.Effect<Meeting, MeetingNotFoundError | NotMeetingOwnerError | NoMemberWithEmailError>;
  readonly setMyBotPolicy: (
    user: User,
    choice: BotPolicyChoice,
  ) => Effect.Effect<MyBotPolicy, NotAMemberError>;
  readonly listMembers: (
    user: User,
  ) => Effect.Effect<ReadonlyArray<MemberOverview>, NotAnAdminError>;
  readonly deletable: (
    userId: UserId,
    id: MeetingId,
  ) => Effect.Effect<
    Option.Option<DeletableMeeting>,
    NotMeetingOwnerOrAdminError | MeetingNotDeletableError
  >;
  readonly endedBefore: (
    cutoff: DateTime.Utc,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<DeletableMeeting>>;
  readonly removeRecordings: (
    meeting: DeletableMeeting,
  ) => Effect.Effect<void, RecordingWriteError>;
  readonly removeMeeting: (meeting: DeletableMeeting) => Effect.Effect<MeetingRemoval>;
}

const RECORDING_REMOVAL_CONCURRENCY = 4;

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

const sharesOf = (record: MeetingRecord, members: ReadonlyArray<MemberRecord>) => {
  const byId = new Map(members.map((member) => [member.userId, member]));

  return record.sharedWith.flatMap((userId) => {
    const member = byId.get(userId);

    return member === undefined
      ? []
      : [new Share({ userId, name: member.name, email: member.email })];
  });
};

const toMeeting = (record: MeetingRecord, members: ReadonlyArray<MemberRecord>): Meeting =>
  new Meeting({
    id: record.id,
    source: sourceOf(record),
    title: titleOf(record),
    link: record.link,
    platform: record.platform,
    startsAt: record.startsAt,
    endsAt: Option.getOrNull(record.endsAt),
    ownerId: record.ownerId,
    sharedWith: sharesOf(record, members),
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

const toDeletable = (target: DeletionTarget): DeletableMeeting => ({
  meetingId: target.meetingId,
  botSessionIds: target.botSessions.map((session) => session.id),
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

      const isCurrentMember = (members: ReadonlyArray<MemberRecord>, userId: UserId) =>
        members.some((member) => member.userId === userId);

      const readable = Effect.fnUntraced(function* (reader: UserId, id: MeetingId) {
        const { members } = yield* organization.snapshot;

        const found = isCurrentMember(members, reader)
          ? yield* store.findMeeting(reader, id)
          : Option.none<MeetingRecord>();

        if (Option.isNone(found)) {
          return yield* new MeetingNotFoundError({ meetingId: id });
        }

        return { record: found.value, members };
      });

      const owned = Effect.fnUntraced(function* (userId: UserId, id: MeetingId, operation: string) {
        const found = yield* readable(userId, id);

        if (found.record.ownerId !== userId) {
          return yield* new NotMeetingOwnerError({ meetingId: id, operation });
        }

        return found;
      });

      const present = (reader: UserId, id: MeetingId) =>
        Effect.map(readable(reader, id), ({ record, members }) => toMeeting(record, members));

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
        yield* organization.requireMember(owner);

        const { policy, members } = yield* organization.snapshot;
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

        return toMeeting(yield* Effect.orDie(Effect.fromOption(stored)), members);
      });

      const cancelBot = Effect.fn("MeetingsService.cancelBot")(function* (
        userId: UserId,
        id: MeetingId,
      ) {
        const { record, members } = yield* owned(userId, id, "cancel its Notetaker");
        const latest = latestOf(record);

        if (Option.isNone(latest) || latest.value.state === "cancelled") {
          return toMeeting(record, members);
        }

        const { state, id: botSessionId } = latest.value;

        if (!isCancellable(state)) {
          return yield* new BotNotCancellableError({ meetingId: id, state });
        }

        yield* mailbox
          .send(botSessionId, BotSessionMessage.cases.Cancel.make({ by: userId }))
          .pipe(Effect.mapError(() => new BotSessionUnreachableError({ meetingId: id })));

        return yield* present(userId, id);
      });

      const getMeeting = Effect.fn("MeetingsService.getMeeting")(function* (
        userId: UserId,
        id: MeetingId,
      ) {
        return yield* present(userId, id);
      });

      const listMeetings = Effect.fn("MeetingsService.listMeetings")(function* (
        userId: UserId,
        input: MeetingRangeInput,
      ) {
        const { members } = yield* organization.snapshot;

        if (!isCurrentMember(members, userId)) {
          return [];
        }

        const now = yield* DateTime.now;
        const records = yield* store.listMeetings(userId, meetingRange(input, now));

        return records.map(toSummary);
      });

      const requireAccess = Effect.fn("MeetingsService.requireAccess")(function* (
        userId: UserId,
        id: MeetingId,
      ) {
        const { record } = yield* readable(userId, id);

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

      const listRecordedMeetings = Effect.fn("MeetingsService.listRecordedMeetings")(function* (
        userId: UserId,
      ) {
        const { members } = yield* organization.snapshot;

        if (!isCurrentMember(members, userId)) {
          return [];
        }

        return yield* store.listRecordedMeetings(userId);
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
                  Effect.logWarning(
                    "Bot Session did not answer the wake; the sweep wakes it again next minute",
                    error,
                  ),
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
        const { record } = yield* owned(userId, id, "skip it");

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

        return yield* present(userId, id);
      });

      const memberToShareWith = (members: ReadonlyArray<MemberRecord>, memberEmail: string) =>
        Effect.fromOption(addressBook(members)(memberEmail)).pipe(
          Effect.mapError(() => new NoMemberWithEmailError({ email: memberEmail })),
        );

      const shareMeeting = Effect.fn("MeetingsService.shareMeeting")(function* (
        userId: UserId,
        id: MeetingId,
        memberEmail: string,
      ) {
        const { record, members } = yield* owned(userId, id, "share it");
        const member = yield* memberToShareWith(members, memberEmail);

        if (member.userId !== record.ownerId) {
          yield* store.share({
            meetingId: record.id,
            memberId: member.userId,
            sharedBy: userId,
            at: yield* DateTime.now,
          });
        }

        return yield* present(userId, id);
      });

      const unshareMeeting = Effect.fn("MeetingsService.unshareMeeting")(function* (
        userId: UserId,
        id: MeetingId,
        memberEmail: string,
      ) {
        const { record, members } = yield* owned(userId, id, "stop sharing it");
        const member = yield* memberToShareWith(members, memberEmail);

        yield* store.unshare(record.id, member.userId);

        return yield* present(userId, id);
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

      const deletable = Effect.fn("MeetingsService.deletable")(function* (
        userId: UserId,
        id: MeetingId,
      ) {
        const { members } = yield* organization.snapshot;
        const caller = members.find((member) => member.userId === userId);
        const target = caller === undefined ? Option.none() : yield* store.findDeletionTarget(id);

        if (caller === undefined || Option.isNone(target)) {
          return Option.none<DeletableMeeting>();
        }

        if (target.value.ownerId !== userId && !caller.isAdmin) {
          if (Option.isNone(yield* store.findMeeting(userId, id))) {
            return Option.none<DeletableMeeting>();
          }

          return yield* new NotMeetingOwnerOrAdminError({ meetingId: id, operation: "delete it" });
        }

        if (!target.value.botSessions.every((session) => isEnded(session.state))) {
          return yield* new MeetingNotDeletableError({ meetingId: id, reason: "notetaker_active" });
        }

        const now = yield* DateTime.now;

        if (Option.exists(target.value.endsAt, (endsAt) => DateTime.isGreaterThan(endsAt, now))) {
          return yield* new MeetingNotDeletableError({ meetingId: id, reason: "not_ended" });
        }

        return Option.some(toDeletable(target.value));
      });

      const endedBefore = Effect.fn("MeetingsService.endedBefore")(function* (
        cutoff: DateTime.Utc,
        limit: number,
      ) {
        const targets = yield* store.findEndedBefore(cutoff, limit);

        return targets.map(toDeletable);
      });

      const removeRecordings = Effect.fn("MeetingsService.removeRecordings")(function* (
        meeting: DeletableMeeting,
      ) {
        yield* Effect.forEach(meeting.botSessionIds, archive.remove, {
          concurrency: RECORDING_REMOVAL_CONCURRENCY,
          discard: true,
        });
      });

      const removeMeeting = Effect.fn("MeetingsService.removeMeeting")(function* (
        meeting: DeletableMeeting,
      ) {
        return yield* store.removeMeeting(meeting.meetingId);
      });

      return {
        sendBot,
        cancelBot,
        getMeeting,
        listMeetings,
        requireAccess,
        listRecordedMeetings,
        readBotSession,
        readRecording,
        discardCancelledRecording,
        reportTranscription,
        wakeOverdue,
        syncFromCalendar,
        syncStale,
        checkBeforeJoin,
        skipMeeting,
        shareMeeting,
        unshareMeeting,
        setMyBotPolicy,
        listMembers,
        deletable,
        endedBefore,
        removeRecordings,
        removeMeeting,
      };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make);
}

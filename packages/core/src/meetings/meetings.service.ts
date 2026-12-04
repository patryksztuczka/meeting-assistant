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
import type { MeetingNotSkippableError } from "@meeting-assistant/domain/meetings/meeting.errors";
import type {
  MemberOverview,
  MyBotPolicy,
  BotPolicyChoice,
} from "@meeting-assistant/domain/meetings/members";
import type {
  NotAMemberError,
  NotAnAdminError,
} from "@meeting-assistant/domain/organization/organization.errors";
import { Context, DateTime, Effect, Layer, Option } from "effect";

import type { CalendarUnavailableError, ICalUId } from "../calendar/index.ts";
import { OrganizationService, leaveRulesOf, lobbyTimeoutOf } from "../organization/index.ts";
import { BotSessionMessage, isCancellable } from "./bot-session-machine.ts";
import type { TranscriptionOutcome } from "./bot-session-machine.ts";
import { BotSessionMailbox } from "./bot-session-mailbox.ts";
import { adHocReuseSince } from "./meeting-link.ts";
import { meetingRange } from "./meeting-range.ts";
import { MeetingStore } from "./meeting.store.ts";
import type { BotSessionWithHistory, LatestBotSession, MeetingRecord } from "./meeting.store.ts";
import type {
  BotSessionUnavailableError,
  MeetingPlanConflictError,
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
    meetingId: MeetingId,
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

const NOTHING_SENT = "No Notetaker has been sent to this meeting.";

const notBuilt = (method: string) => Effect.die(`MeetingsService.${method} is not built yet`);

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

      const findOwned = Effect.fnUntraced(function* (userId: UserId, id: MeetingId) {
        const found = yield* store.findMeeting(userId, id);

        if (Option.isNone(found)) {
          return yield* new MeetingNotFoundError({ meetingId: id });
        }

        return found.value;
      });

      const wake = (botSessionId: BotSessionId) =>
        mailbox.send(botSessionId, BotSessionMessage.cases.Wake.make({}));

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
        syncFromCalendar: () => notBuilt("syncFromCalendar"),
        syncStale: notBuilt("syncStale"),
        checkBeforeJoin: () => notBuilt("checkBeforeJoin"),
        skipMeeting: () => notBuilt("skipMeeting"),
        setMyBotPolicy: () => notBuilt("setMyBotPolicy"),
        listMembers: () => notBuilt("listMembers"),
      };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make).pipe(
    Layer.provide(OrganizationService.layer),
  );
}

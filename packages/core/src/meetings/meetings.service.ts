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
} from "@meeting-assistant/domain/meetings/meeting";
import {
  BotNotCancellableError,
  BotSessionUnreachableError,
  MeetingNotFoundError,
} from "@meeting-assistant/domain/meetings/meeting.errors";
import { Context, DateTime, Effect, Layer, Option } from "effect";

import { OrganizationPolicies } from "../organization/index.ts";
import { BotSessionMessage, isCancellable } from "./bot-session-machine.ts";
import type { TranscriptionOutcome } from "./bot-session-machine.ts";
import { BotSessionMailbox } from "./bot-session-mailbox.ts";
import { adHocReuseSince } from "./meeting-link.ts";
import { meetingRange } from "./meeting-range.ts";
import { MeetingStore } from "./meeting.store.ts";
import type { BotSessionWithHistory, MeetingRecord } from "./meeting.store.ts";
import type { BotSessionUnavailableError, RecordingReadError } from "./meetings.errors.ts";
import { notetakerChatMessage, notetakerName } from "./notetaker-name.ts";
import { RecordingArchive } from "./recording-archive.ts";
import type { Recording } from "./recording-archive.ts";
import { historyText } from "./state-history-text.ts";

export interface LatestBotSession {
  readonly id: BotSessionId;
  readonly state: BotSessionState;
  readonly reason: HistoryReason;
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
  readonly readRecording: (id: BotSessionId) => Effect.Effect<Recording, RecordingReadError>;
  readonly reportTranscription: (
    id: BotSessionId,
    outcome: TranscriptionOutcome,
  ) => Effect.Effect<void, BotSessionUnavailableError>;
  readonly rearmOverdue: Effect.Effect<number>;
}

const REARM_CONCURRENCY = 4;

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
    link: record.link,
    platform: record.platform,
    startsAt: record.startsAt,
    ownerId: record.ownerId,
    botSessions: newestFirst(record.botSessions).map(toView),
    summary: summaryOf(record),
  });

const toSummary = (record: MeetingRecord): MeetingSummary =>
  new MeetingSummary({
    id: record.id,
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
      const policies = yield* OrganizationPolicies;

      const findOwned = Effect.fnUntraced(function* (userId: UserId, id: MeetingId) {
        const found = yield* store.findMeeting(userId, id);

        if (Option.isNone(found)) {
          return yield* new MeetingNotFoundError({ meetingId: id });
        }

        return found.value;
      });

      const arm = (botSessionId: BotSessionId) =>
        mailbox.send(botSessionId, BotSessionMessage.cases.Arm.make({ botSessionId }));

      const sendBot = Effect.fn("MeetingsService.sendBot")(function* (
        owner: User,
        link: MeetingLink,
      ) {
        const policy = yield* policies.current;
        const now = yield* DateTime.now;

        const sent = yield* store.sendAdHoc({
          ownerId: owner.id,
          link,
          platform: platformOf(link),
          sentAt: now,
          reuseSince: adHocReuseSince(now),
          notetakerName: notetakerName(policy.notetakerNameTemplate, owner.name),
          chatMessage: notetakerChatMessage(owner.name),
          rules: { lobbyTimeout: policy.lobbyTimeout, leaveRules: policy.leaveRules },
        });

        yield* arm(sent.botSessionId).pipe(
          Effect.catchTag("BotSessionUnavailableError", (error) =>
            Effect.logWarning("Notetaker sent but not armed; the sweep arms it again", error),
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
          .send(botSessionId, BotSessionMessage.cases.Cancel.make({ botSessionId, by: userId }))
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

      const readRecording = Effect.fn("MeetingsService.readRecording")(function* (
        id: BotSessionId,
      ) {
        return yield* archive.read(id);
      });

      const reportTranscription = Effect.fn("MeetingsService.reportTranscription")(function* (
        id: BotSessionId,
        outcome: TranscriptionOutcome,
      ) {
        yield* mailbox.send(
          id,
          BotSessionMessage.cases.TranscriptionFinished.make({ botSessionId: id, outcome }),
        );
      });

      const rearmOverdue = Effect.gen(function* () {
        const now = yield* DateTime.now;
        const overdue = yield* store.findOverdueScheduled(now);

        const armed = yield* Effect.forEach(
          overdue,
          (botSessionId) =>
            arm(botSessionId).pipe(
              Effect.as(1),
              Effect.catchTag("BotSessionUnavailableError", (error) =>
                Effect.as(
                  Effect.logWarning("Overdue Bot Session did not answer the arm", error),
                  0,
                ),
              ),
            ),
          { concurrency: REARM_CONCURRENCY },
        );

        return armed.reduce((total, count) => total + count, 0);
      }).pipe(Effect.withSpan("MeetingsService.rearmOverdue"));

      return {
        sendBot,
        cancelBot,
        getMeeting,
        listMeetings,
        requireAccess,
        readRecording,
        reportTranscription,
        rearmOverdue,
      };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make).pipe(
    Layer.provide(OrganizationPolicies.layer),
  );
}

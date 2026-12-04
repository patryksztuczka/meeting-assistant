import type { UserId } from "@meeting-assistant/domain/identity/user";
import type {
  BotSessionId,
  BotSessionState,
  HistoryReason,
  MeetingId,
  MeetingLink,
  Platform,
} from "@meeting-assistant/domain/meetings/meeting";
import { Context, Schema } from "effect";
import type { DateTime, Effect, Option } from "effect";

import type { ICalUId, TimeWindow } from "../calendar/index.ts";
import { LeaveRules } from "../organization/index.ts";
import type { CalendarPlan, MeetingStanding } from "./calendar-plan.ts";

export const BotSessionRules = Schema.Struct({
  lobbyTimeout: Schema.DurationFromMillis,
  leaveRules: LeaveRules,
});

export type BotSessionRules = typeof BotSessionRules.Type;

export interface CalendarTarget {
  readonly iCalUId: ICalUId;
  readonly startsAt: DateTime.Utc;
  readonly link: MeetingLink;
  readonly notetakerName: string;
  readonly chatMessage: string;
  readonly standing: MeetingStanding;
}

export interface BotSessionRecord {
  readonly id: BotSessionId;
  readonly meetingId: MeetingId;
  readonly state: BotSessionState;
  readonly version: number;
  readonly attempt: number;
  readonly link: MeetingLink;
  readonly notetakerName: string;
  readonly chatMessage: string;
  readonly rules: BotSessionRules;
  readonly meetingEndsAt: Option.Option<DateTime.Utc>;
  readonly target: Option.Option<CalendarTarget>;
  readonly scheduledFor: DateTime.Utc;
  readonly recordingStartedAt: Option.Option<DateTime.Utc>;
  readonly recordingEndedAt: Option.Option<DateTime.Utc>;
  readonly endedAt: Option.Option<DateTime.Utc>;
  readonly createdAt: DateTime.Utc;
}

export interface HistoryEntryRecord {
  readonly version: number;
  readonly at: DateTime.Utc;
  readonly state: BotSessionState;
  readonly reason: HistoryReason;
  readonly detail: Option.Option<string>;
}

export interface BotSessionWithHistory extends BotSessionRecord {
  readonly history: ReadonlyArray<HistoryEntryRecord>;
}

export interface CalendarOrigin {
  readonly iCalUId: ICalUId;
  readonly title: Option.Option<string>;
  readonly standing: MeetingStanding;
}

export interface MeetingRecord {
  readonly id: MeetingId;
  readonly calendar: Option.Option<CalendarOrigin>;
  readonly ownerId: UserId;
  readonly link: MeetingLink;
  readonly platform: Platform;
  readonly startsAt: DateTime.Utc;
  readonly endsAt: Option.Option<DateTime.Utc>;
  readonly createdAt: DateTime.Utc;
  readonly botSessions: ReadonlyArray<BotSessionWithHistory>;
  readonly sharedWith: ReadonlyArray<UserId>;
}

export interface RecordedMeeting {
  readonly meetingId: MeetingId;
  readonly title: Option.Option<string>;
}

export interface MeetingRange {
  readonly from: DateTime.Utc;
  readonly to: DateTime.Utc;
}

export interface AdHocSend {
  readonly ownerId: UserId;
  readonly link: MeetingLink;
  readonly platform: Platform;
  readonly sentAt: DateTime.Utc;
  readonly reuseSince: DateTime.Utc;
  readonly notetakerName: string;
  readonly chatMessage: string;
  readonly rules: BotSessionRules;
}

export interface ShareWrite {
  readonly meetingId: MeetingId;
  readonly memberId: UserId;
  readonly sharedBy: UserId;
  readonly at: DateTime.Utc;
}

export interface SentBot {
  readonly meetingId: MeetingId;
  readonly botSessionId: BotSessionId;
  readonly created: boolean;
}

export interface SessionChange {
  readonly state: BotSessionState;
  readonly reason: HistoryReason;
  readonly detail: Option.Option<string>;
  readonly attempt?: number;
  readonly scheduledFor?: DateTime.Utc;
  readonly link?: MeetingLink;
  readonly notetakerName?: string;
  readonly chatMessage?: string;
  readonly recordingStartedAt?: DateTime.Utc;
  readonly recordingEndedAt?: DateTime.Utc;
  readonly endedAt?: DateTime.Utc;
}

export type CommitResult = "committed" | "stale";

export interface LatestBotSession {
  readonly id: BotSessionId;
  readonly state: BotSessionState;
  readonly reason: HistoryReason;
}

export interface CalendarMeetingBotSession extends LatestBotSession {
  readonly recordingStartedAt: Option.Option<DateTime.Utc>;
}

export interface PlanBasis {
  readonly calendarRevision: number;
  readonly organizationVersion: number;
}

export interface PlanBaseRecord extends PlanBasis {
  readonly iCalUId: ICalUId;
}

export interface StoredCalendarMeeting {
  readonly meetingId: MeetingId;
  readonly ownerId: UserId;
  readonly startsAt: DateTime.Utc;
  readonly endsAt: DateTime.Utc;
  readonly link: MeetingLink;
  readonly standing: MeetingStanding;
  readonly notetakerName: string;
  readonly chatMessage: string;
  readonly latestBotSession: Option.Option<CalendarMeetingBotSession>;
}

export interface CalendarPlanState {
  readonly version: number;
  readonly basis: PlanBasis;
  readonly meeting: Option.Option<StoredCalendarMeeting>;
}

export interface CalendarBotSession {
  readonly scheduledFor: DateTime.Utc;
  readonly rules: BotSessionRules;
}

export interface CalendarPlanWrite {
  readonly iCalUId: ICalUId;
  readonly expectedVersion: Option.Option<number>;
  readonly basis: PlanBasis;
  readonly plan: CalendarPlan;
  readonly startsAt: Option.Option<DateTime.Utc>;
  readonly newBotSession: Option.Option<CalendarBotSession>;
  readonly at: DateTime.Utc;
}

export interface PlanApplied {
  readonly meetingId: Option.Option<MeetingId>;
  readonly wake: Option.Option<BotSessionId>;
}

export type ApplyPlanResult = "stale" | PlanApplied;

export interface DeletionBotSession {
  readonly id: BotSessionId;
  readonly state: BotSessionState;
}

export interface DeletionTarget {
  readonly meetingId: MeetingId;
  readonly ownerId: UserId;
  readonly endsAt: Option.Option<DateTime.Utc>;
  readonly botSessions: ReadonlyArray<DeletionBotSession>;
}

export type MeetingRemoval = "removed" | "attended";

export interface MeetingStoreApi {
  readonly sendAdHoc: (request: AdHocSend) => Effect.Effect<SentBot>;
  readonly findMeeting: (
    reader: UserId,
    id: MeetingId,
  ) => Effect.Effect<Option.Option<MeetingRecord>>;
  readonly listMeetings: (
    reader: UserId,
    range: MeetingRange,
  ) => Effect.Effect<ReadonlyArray<MeetingRecord>>;
  readonly listRecordedMeetings: (reader: UserId) => Effect.Effect<ReadonlyArray<RecordedMeeting>>;
  readonly share: (write: ShareWrite) => Effect.Effect<void>;
  readonly unshare: (meetingId: MeetingId, memberId: UserId) => Effect.Effect<void>;
  readonly loadBotSession: (id: BotSessionId) => Effect.Effect<Option.Option<BotSessionRecord>>;
  readonly commitChange: (
    id: BotSessionId,
    expectedVersion: number,
    change: SessionChange,
  ) => Effect.Effect<CommitResult>;
  readonly findOverdue: (now: DateTime.Utc) => Effect.Effect<ReadonlyArray<BotSessionId>>;
  readonly loadCalendarPlan: (iCalUId: ICalUId) => Effect.Effect<Option.Option<CalendarPlanState>>;
  readonly applyCalendarPlan: (write: CalendarPlanWrite) => Effect.Effect<ApplyPlanResult>;
  readonly planBases: (window: TimeWindow) => Effect.Effect<ReadonlyArray<PlanBaseRecord>>;
  readonly upcomingCalendarMeetingsOf: (
    userId: UserId,
    window: TimeWindow,
  ) => Effect.Effect<ReadonlyArray<ICalUId>>;
  readonly skip: (meetingId: MeetingId, userId: UserId, at: DateTime.Utc) => Effect.Effect<void>;
  readonly findDeletionTarget: (id: MeetingId) => Effect.Effect<Option.Option<DeletionTarget>>;
  readonly findEndedBefore: (
    cutoff: DateTime.Utc,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<DeletionTarget>>;
  readonly removeMeeting: (id: MeetingId) => Effect.Effect<MeetingRemoval>;
  readonly skipsOf: (
    iCalUIds: ReadonlyArray<ICalUId>,
  ) => Effect.Effect<ReadonlyMap<ICalUId, ReadonlySet<UserId>>>;
}

export class MeetingStore extends Context.Service<MeetingStore, MeetingStoreApi>()(
  "meeting-assistant/core/meetings/MeetingStore",
) {}

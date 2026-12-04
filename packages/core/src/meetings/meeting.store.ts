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

import { LeaveRules } from "../organization/index.ts";

export const BotSessionRules = Schema.Struct({
  lobbyTimeout: Schema.DurationFromMillis,
  leaveRules: LeaveRules,
});

export type BotSessionRules = typeof BotSessionRules.Type;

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

export interface MeetingRecord {
  readonly id: MeetingId;
  readonly ownerId: UserId;
  readonly link: MeetingLink;
  readonly platform: Platform;
  readonly startsAt: DateTime.Utc;
  readonly endsAt: Option.Option<DateTime.Utc>;
  readonly createdAt: DateTime.Utc;
  readonly botSessions: ReadonlyArray<BotSessionWithHistory>;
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
  readonly recordingStartedAt?: DateTime.Utc;
  readonly recordingEndedAt?: DateTime.Utc;
  readonly endedAt?: DateTime.Utc;
}

export type CommitResult = "committed" | "stale";

export interface MeetingStoreApi {
  readonly sendAdHoc: (request: AdHocSend) => Effect.Effect<SentBot>;
  readonly findMeeting: (
    ownerId: UserId,
    id: MeetingId,
  ) => Effect.Effect<Option.Option<MeetingRecord>>;
  readonly listMeetings: (
    ownerId: UserId,
    range: MeetingRange,
  ) => Effect.Effect<ReadonlyArray<MeetingRecord>>;
  readonly loadBotSession: (id: BotSessionId) => Effect.Effect<Option.Option<BotSessionRecord>>;
  readonly commitChange: (
    id: BotSessionId,
    expectedVersion: number,
    change: SessionChange,
  ) => Effect.Effect<CommitResult>;
  readonly findOverdueScheduled: (
    before: DateTime.Utc,
  ) => Effect.Effect<ReadonlyArray<BotSessionId>>;
}

export class MeetingStore extends Context.Service<MeetingStore, MeetingStoreApi>()(
  "meeting-assistant/core/meetings/MeetingStore",
) {}

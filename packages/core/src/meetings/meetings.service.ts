import type { User, UserId } from "@meeting-assistant/domain/identity/user";
import type {
  BotSessionId,
  BotSessionState,
  HistoryReason,
  Meeting,
  MeetingId,
  MeetingLink,
  MeetingRangeInput,
  MeetingSummary,
} from "@meeting-assistant/domain/meetings/meeting";
import type {
  BotNotCancellableError,
  BotSessionUnreachableError,
  MeetingNotFoundError,
} from "@meeting-assistant/domain/meetings/meeting.errors";
import { Context } from "effect";
import type { Effect, Option } from "effect";

import type { TranscriptionOutcome } from "./bot-session-machine.ts";
import type { BotSessionUnavailableError, RecordingReadError } from "./meetings.errors.ts";
import type { Recording } from "./recording-archive.ts";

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

export class MeetingsService extends Context.Service<MeetingsService, MeetingsServiceApi>()(
  "meeting-assistant/core/meetings/MeetingsService",
) {}

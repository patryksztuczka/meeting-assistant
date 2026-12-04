import type { BotSessionId, MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import type { Segment, TranscriptId } from "@meeting-assistant/domain/transcripts/transcript";
import { Context } from "effect";
import type { DateTime, Effect, Option } from "effect";

export interface NewTranscript {
  readonly meetingId: MeetingId;
  readonly botSessionId: BotSessionId;
  readonly recordingStartedAt: DateTime.Utc;
  readonly speakers: ReadonlyArray<string>;
  readonly segments: ReadonlyArray<Segment>;
  readonly createdAt: DateTime.Utc;
}

export interface StoredTranscript extends NewTranscript {
  readonly id: TranscriptId;
}

export interface TranscriptStoreApi {
  readonly replace: (transcript: NewTranscript) => Effect.Effect<TranscriptId>;
  readonly findLatestForMeeting: (id: MeetingId) => Effect.Effect<Option.Option<StoredTranscript>>;
  readonly deleteForMeeting: (id: MeetingId) => Effect.Effect<void>;
}

export class TranscriptStore extends Context.Service<TranscriptStore, TranscriptStoreApi>()(
  "meeting-assistant/core/transcripts/TranscriptStore",
) {}

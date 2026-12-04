import type { BotSessionId, MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import type {
  SearchQuery,
  Segment,
  TranscriptId,
} from "@meeting-assistant/domain/transcripts/transcript";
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

export interface SegmentSearch {
  readonly meetingIds: ReadonlyArray<MeetingId>;
  readonly query: SearchQuery;
  readonly from: Option.Option<DateTime.Utc>;
  readonly to: Option.Option<DateTime.Utc>;
  readonly speaker: Option.Option<string>;
  readonly limit: number;
}

export interface FoundSegment {
  readonly meetingId: MeetingId;
  readonly speaker: string;
  readonly at: DateTime.Utc;
  readonly startMs: number;
  readonly snippet: string;
}

export interface TranscriptStoreApi {
  readonly replace: (transcript: NewTranscript) => Effect.Effect<TranscriptId>;
  readonly findLatestForMeeting: (id: MeetingId) => Effect.Effect<Option.Option<StoredTranscript>>;
  readonly deleteForMeeting: (id: MeetingId) => Effect.Effect<void>;
  readonly search: (search: SegmentSearch) => Effect.Effect<ReadonlyArray<FoundSegment>>;
}

export class TranscriptStore extends Context.Service<TranscriptStore, TranscriptStoreApi>()(
  "meeting-assistant/core/transcripts/TranscriptStore",
) {}

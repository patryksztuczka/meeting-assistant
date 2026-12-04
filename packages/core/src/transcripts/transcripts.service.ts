import type { UserId } from "@meeting-assistant/domain/identity/user";
import type { MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import type { MeetingNotFoundError } from "@meeting-assistant/domain/meetings/meeting.errors";
import type {
  GetTranscriptResult,
  TranscriptDelivery,
  TranscriptFormat,
} from "@meeting-assistant/domain/transcripts/transcript";
import type {
  NoTranscriptError,
  TranscriptNotReadyError,
} from "@meeting-assistant/domain/transcripts/transcript.errors";
import { Context } from "effect";
import type { Effect } from "effect";

import type { TranscriptLinkInvalidError } from "./transcripts.errors.ts";

export interface RenderedTranscript {
  readonly format: TranscriptFormat;
  readonly fileName: string;
  readonly content: string;
}

export interface TranscriptsServiceApi {
  readonly read: (
    userId: UserId,
    meetingId: MeetingId,
    format: TranscriptFormat,
    delivery: TranscriptDelivery,
  ) => Effect.Effect<
    GetTranscriptResult,
    MeetingNotFoundError | TranscriptNotReadyError | NoTranscriptError
  >;
  readonly readForLink: (
    token: string,
  ) => Effect.Effect<
    RenderedTranscript,
    TranscriptLinkInvalidError | MeetingNotFoundError | NoTranscriptError
  >;
}

export class TranscriptsService extends Context.Service<
  TranscriptsService,
  TranscriptsServiceApi
>()("meeting-assistant/core/transcripts/TranscriptsService") {}

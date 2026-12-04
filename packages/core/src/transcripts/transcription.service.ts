import type { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Context } from "effect";
import type { Effect } from "effect";

import type { TranscriptionRetryableError } from "./transcripts.errors.ts";

export interface TranscriptionServiceApi {
  readonly transcribe: (id: BotSessionId) => Effect.Effect<void, TranscriptionRetryableError>;
}

export class TranscriptionService extends Context.Service<
  TranscriptionService,
  TranscriptionServiceApi
>()("meeting-assistant/core/transcripts/TranscriptionService") {}

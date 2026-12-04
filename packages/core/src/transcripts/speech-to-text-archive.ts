import type { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Context } from "effect";
import type { Effect, Schema } from "effect";

import type { SpeechToTextArchiveError } from "./transcripts.errors.ts";

export interface SpeechToTextArchiveApi {
  readonly put: (
    id: BotSessionId,
    raw: Schema.Json,
  ) => Effect.Effect<void, SpeechToTextArchiveError>;
  readonly remove: (id: BotSessionId) => Effect.Effect<void, SpeechToTextArchiveError>;
}

export class SpeechToTextArchive extends Context.Service<
  SpeechToTextArchive,
  SpeechToTextArchiveApi
>()("meeting-assistant/core/transcripts/SpeechToTextArchive") {}

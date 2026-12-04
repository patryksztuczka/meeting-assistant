import { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Schema } from "effect";

export class SpeechToTextError extends Schema.TaggedError<
  SpeechToTextError,
  { readonly brand: unique symbol }
>()("SpeechToTextError", { retryable: Schema.Boolean, cause: Schema.Defect() }) {}

export class SpeechToTextArchiveError extends Schema.TaggedError<
  SpeechToTextArchiveError,
  { readonly brand: unique symbol }
>()("SpeechToTextArchiveError", { botSessionId: BotSessionId, cause: Schema.Defect() }) {}

export class TranscriptionRetryableError extends Schema.TaggedError<
  TranscriptionRetryableError,
  { readonly brand: unique symbol }
>()("TranscriptionRetryableError", { botSessionId: BotSessionId, cause: Schema.Defect() }) {}

export class TranscriptLinkInvalidError extends Schema.TaggedError<
  TranscriptLinkInvalidError,
  { readonly brand: unique symbol }
>()("TranscriptLinkInvalidError", {
  reason: Schema.Literals(["malformed", "bad_signature", "expired"]),
}) {}

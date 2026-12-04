import { Attempt } from "@meeting-assistant/domain/meetings/bot-protocol";
import { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Schema } from "effect";

import { ICalUId } from "../calendar/index.ts";

export class BotSessionUnavailableError extends Schema.TaggedError<
  BotSessionUnavailableError,
  { readonly brand: unique symbol }
>()("BotSessionUnavailableError", { botSessionId: BotSessionId, cause: Schema.Defect() }) {}

export class RecordingPartRejectedError extends Schema.TaggedError<
  RecordingPartRejectedError,
  { readonly brand: unique symbol }
>()("RecordingPartRejectedError", {
  botSessionId: BotSessionId,
  attempt: Attempt,
  reason: Schema.Literals(["session_ended", "unknown_attempt"]),
}) {}

export class BotStartError extends Schema.TaggedError<
  BotStartError,
  { readonly brand: unique symbol }
>()("BotStartError", { botSessionId: BotSessionId, attempt: Attempt, cause: Schema.Defect() }) {}

export class RecordingWriteError extends Schema.TaggedError<
  RecordingWriteError,
  { readonly brand: unique symbol }
>()("RecordingWriteError", { botSessionId: BotSessionId, cause: Schema.Defect() }) {}

export class RecordingReadError extends Schema.TaggedError<
  RecordingReadError,
  { readonly brand: unique symbol }
>()("RecordingReadError", { botSessionId: BotSessionId, cause: Schema.Defect() }) {}

export class RecordingStoppedPublishError extends Schema.TaggedError<
  RecordingStoppedPublishError,
  { readonly brand: unique symbol }
>()("RecordingStoppedPublishError", { botSessionId: BotSessionId, cause: Schema.Defect() }) {}

export class MeetingPlanConflictError extends Schema.TaggedError<
  MeetingPlanConflictError,
  { readonly brand: unique symbol }
>()("MeetingPlanConflictError", { iCalUId: ICalUId }) {}

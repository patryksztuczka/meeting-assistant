import { NotAdmittedReason } from "@meeting-assistant/domain/meetings/bot-protocol";
import { Schema } from "effect";

export class PageActionError extends Schema.TaggedError<
  PageActionError,
  { readonly brand: unique symbol }
>()("PageActionError", { action: Schema.String, cause: Schema.Defect() }) {}

export class JoinFailedError extends Schema.TaggedError<
  JoinFailedError,
  { readonly brand: unique symbol }
>()("JoinFailedError", { reason: Schema.String, detail: Schema.String }) {}

export class BrowserLaunchError extends Schema.TaggedError<
  BrowserLaunchError,
  { readonly brand: unique symbol }
>()("BrowserLaunchError", { cause: Schema.Defect() }) {}

export class AudioCaptureError extends Schema.TaggedError<
  AudioCaptureError,
  { readonly brand: unique symbol }
>()("AudioCaptureError", { operation: Schema.String, cause: Schema.Defect() }) {}

export class StaleAttemptError extends Schema.TaggedError<
  StaleAttemptError,
  { readonly brand: unique symbol }
>()("StaleAttemptError", { attempt: Schema.Int }) {}

export class DeliveryFailedError extends Schema.TaggedError<
  DeliveryFailedError,
  { readonly brand: unique symbol }
>()("DeliveryFailedError", {
  target: Schema.String,
  status: Schema.NullOr(Schema.Int),
  cause: Schema.Defect(),
}) {}

export class NotAdmittedError extends Schema.TaggedError<
  NotAdmittedError,
  { readonly brand: unique symbol }
>()("NotAdmittedError", { reason: NotAdmittedReason }) {}

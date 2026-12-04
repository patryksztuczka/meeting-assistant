import { UserId } from "@meeting-assistant/domain/identity/user";
import { Schema } from "effect";

import { EntraObjectId } from "../organization/index.ts";
import { ICalUId, SubscriptionId } from "./calendar-event.ts";

export class CalendarSourceError extends Schema.TaggedError<
  CalendarSourceError,
  { readonly brand: unique symbol }
>()("CalendarSourceError", {
  mailbox: EntraObjectId,
  reason: Schema.Literals(["no_mailbox", "forbidden", "unavailable"]),
  retryable: Schema.Boolean,
  cause: Schema.Defect(),
}) {}

export class DeltaCursorExpiredError extends Schema.TaggedError<
  DeltaCursorExpiredError,
  { readonly brand: unique symbol }
>()("DeltaCursorExpiredError", { mailbox: EntraObjectId }) {}

export class SubscriptionGoneError extends Schema.TaggedError<
  SubscriptionGoneError,
  { readonly brand: unique symbol }
>()("SubscriptionGoneError", { subscriptionId: SubscriptionId }) {}

export class CalendarSubscriptionError extends Schema.TaggedError<
  CalendarSubscriptionError,
  { readonly brand: unique symbol }
>()("CalendarSubscriptionError", {
  operation: Schema.Literals(["create", "renew", "reauthorize", "remove"]),
  retryable: Schema.Boolean,
  cause: Schema.Defect(),
}) {}

export class CalendarUnavailableError extends Schema.TaggedError<
  CalendarUnavailableError,
  { readonly brand: unique symbol }
>()("CalendarUnavailableError", { iCalUId: ICalUId, cause: Schema.Defect() }) {}

export class CalendarJobRetryableError extends Schema.TaggedError<
  CalendarJobRetryableError,
  { readonly brand: unique symbol }
>()("CalendarJobRetryableError", { memberId: UserId, cause: Schema.Defect() }) {}

export class CalendarJobPublishError extends Schema.TaggedError<
  CalendarJobPublishError,
  { readonly brand: unique symbol }
>()("CalendarJobPublishError", { cause: Schema.Defect() }) {}

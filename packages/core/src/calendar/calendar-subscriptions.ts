import { Context } from "effect";
import type { DateTime, Effect, Redacted } from "effect";

import type { EntraObjectId } from "../organization/index.ts";
import type { SubscriptionId } from "./calendar-event.ts";
import type { CalendarSubscriptionError, SubscriptionGoneError } from "./calendar.errors.ts";

export interface GraphSubscription {
  readonly id: SubscriptionId;
  readonly expiresAt: DateTime.Utc;
}

export interface CalendarSubscriptionsApi {
  readonly enabled: boolean;
  readonly create: (
    mailbox: EntraObjectId,
    clientState: Redacted.Redacted<string>,
    expiresAt: DateTime.Utc,
  ) => Effect.Effect<GraphSubscription, CalendarSubscriptionError>;
  readonly renew: (
    id: SubscriptionId,
    expiresAt: DateTime.Utc,
  ) => Effect.Effect<GraphSubscription, SubscriptionGoneError | CalendarSubscriptionError>;
  readonly reauthorize: (
    id: SubscriptionId,
  ) => Effect.Effect<void, SubscriptionGoneError | CalendarSubscriptionError>;
  readonly remove: (id: SubscriptionId) => Effect.Effect<void, CalendarSubscriptionError>;
}

export class CalendarSubscriptions extends Context.Service<
  CalendarSubscriptions,
  CalendarSubscriptionsApi
>()("meeting-assistant/core/calendar/CalendarSubscriptions") {}

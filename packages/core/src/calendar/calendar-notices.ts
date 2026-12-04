import { Schema } from "effect";
import type { Option, Redacted } from "effect";

import type { GraphEventId, SubscriptionId } from "./calendar-event.ts";

export interface ChangeNotice {
  readonly subscriptionId: SubscriptionId;
  readonly clientState: Redacted.Redacted<string>;
  readonly eventId: Option.Option<GraphEventId>;
}

export const LifecycleEvent = Schema.Literals([
  "missed",
  "subscription_removed",
  "reauthorization_required",
]);

export type LifecycleEvent = typeof LifecycleEvent.Type;

export interface LifecycleNotice {
  readonly subscriptionId: SubscriptionId;
  readonly clientState: Redacted.Redacted<string>;
  readonly event: LifecycleEvent;
}

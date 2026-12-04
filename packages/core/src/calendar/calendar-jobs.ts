import { UserId } from "@meeting-assistant/domain/identity/user";
import { Context, Schema } from "effect";
import type { Effect } from "effect";

import { GraphEventId, ReconciliationHorizon, SubscriptionId } from "./calendar-event.ts";
import type { CalendarJobPublishError } from "./calendar.errors.ts";

export const CalendarJob = Schema.TaggedUnion({
  EventChanged: { memberId: UserId, eventId: GraphEventId },
  ReconcileMember: { memberId: UserId, horizon: ReconciliationHorizon },
  KeepSubscription: { memberId: UserId },
  ReauthorizeSubscription: { memberId: UserId, subscriptionId: SubscriptionId },
});

export type CalendarJob = typeof CalendarJob.Type;

export interface CalendarJobsApi {
  readonly enqueue: (
    jobs: ReadonlyArray<CalendarJob>,
  ) => Effect.Effect<void, CalendarJobPublishError>;
}

export class CalendarJobs extends Context.Service<CalendarJobs, CalendarJobsApi>()(
  "meeting-assistant/core/calendar/CalendarJobs",
) {}

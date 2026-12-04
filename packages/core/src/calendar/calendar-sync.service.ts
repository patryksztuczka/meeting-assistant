import { Context } from "effect";
import type { Effect } from "effect";

import type { ReconciliationHorizon } from "./calendar-event.ts";
import type { CalendarJob } from "./calendar-jobs.ts";
import type { ChangeNotice, LifecycleNotice } from "./calendar-notices.ts";
import type { CalendarJobRetryableError } from "./calendar.errors.ts";

export interface CalendarSyncServiceApi {
  readonly acceptNotifications: (notices: ReadonlyArray<ChangeNotice>) => Effect.Effect<void>;
  readonly acceptLifecycle: (notices: ReadonlyArray<LifecycleNotice>) => Effect.Effect<void>;
  readonly run: (job: CalendarJob) => Effect.Effect<void, CalendarJobRetryableError>;
  readonly schedule: (horizon: ReconciliationHorizon) => Effect.Effect<number>;
}

export class CalendarSyncService extends Context.Service<
  CalendarSyncService,
  CalendarSyncServiceApi
>()("meeting-assistant/core/calendar/CalendarSyncService") {}

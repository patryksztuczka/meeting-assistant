import type { CalendarSyncStatus } from "@meeting-assistant/domain/calendar/calendar-sync-status";
import type { UserId } from "@meeting-assistant/domain/identity/user";
import { Context } from "effect";
import type { Effect } from "effect";

import type { CalendarEventGroup, GroupRevision, ICalUId, TimeWindow } from "./calendar-event.ts";
import type { CalendarUnavailableError } from "./calendar.errors.ts";

export interface CalendarServiceApi {
  readonly groups: (
    iCalUIds: ReadonlyArray<ICalUId>,
  ) => Effect.Effect<ReadonlyArray<CalendarEventGroup>>;
  readonly revisions: (window: TimeWindow) => Effect.Effect<ReadonlyArray<GroupRevision>>;
  readonly refreshGroup: (iCalUId: ICalUId) => Effect.Effect<void, CalendarUnavailableError>;
  readonly statusOf: (
    memberIds: ReadonlyArray<UserId>,
  ) => Effect.Effect<ReadonlyMap<UserId, CalendarSyncStatus>>;
}

export class CalendarService extends Context.Service<CalendarService, CalendarServiceApi>()(
  "meeting-assistant/core/calendar/CalendarService",
) {}

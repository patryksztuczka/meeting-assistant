import { Context, Schema } from "effect";
import type { Effect } from "effect";

import { ICalUId } from "./calendar-event.ts";

export const CalendarEventsChanged = Schema.TaggedStruct("CalendarEventsChanged", {
  iCalUIds: Schema.Array(ICalUId),
});

export type CalendarEventsChanged = typeof CalendarEventsChanged.Type;

export interface CalendarChangesApi {
  readonly publish: (iCalUIds: ReadonlyArray<ICalUId>) => Effect.Effect<void>;
}

export class CalendarChanges extends Context.Service<CalendarChanges, CalendarChangesApi>()(
  "meeting-assistant/core/calendar/CalendarChanges",
) {}

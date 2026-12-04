import { Context, Schema } from "effect";
import type { Effect, Option } from "effect";

import type { EntraObjectId } from "../organization/index.ts";
import { CalendarEventData, GraphEventId } from "./calendar-event.ts";
import type { DeltaCursor, TimeWindow } from "./calendar-event.ts";
import type { CalendarSourceError, DeltaCursorExpiredError } from "./calendar.errors.ts";

export const FetchedEvent = Schema.TaggedUnion({
  Found: { event: CalendarEventData },
  SeriesMaster: { id: GraphEventId },
  NotFound: {},
});

export type FetchedEvent = typeof FetchedEvent.Type;

export interface DeltaPage {
  readonly changed: ReadonlyArray<CalendarEventData>;
  readonly removed: ReadonlyArray<GraphEventId>;
  readonly cursor: DeltaCursor;
  readonly fullListing: boolean;
}

export interface CalendarSourceApi {
  readonly getEvent: (
    mailbox: EntraObjectId,
    id: GraphEventId,
  ) => Effect.Effect<FetchedEvent, CalendarSourceError>;
  readonly listWindow: (
    mailbox: EntraObjectId,
    window: TimeWindow,
  ) => Effect.Effect<ReadonlyArray<CalendarEventData>, CalendarSourceError>;
  readonly listOccurrences: (
    mailbox: EntraObjectId,
    seriesMasterId: GraphEventId,
    window: TimeWindow,
  ) => Effect.Effect<ReadonlyArray<CalendarEventData>, CalendarSourceError>;
  readonly readChanges: (
    mailbox: EntraObjectId,
    window: TimeWindow,
    cursor: Option.Option<DeltaCursor>,
  ) => Effect.Effect<DeltaPage, CalendarSourceError | DeltaCursorExpiredError>;
}

export class CalendarSource extends Context.Service<CalendarSource, CalendarSourceApi>()(
  "meeting-assistant/core/calendar/CalendarSource",
) {}

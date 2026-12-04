import type { UserId } from "@meeting-assistant/domain/identity/user";
import { Context, Schema } from "effect";
import type { DateTime, Effect } from "effect";

import { CalendarEventData, GraphEventId } from "./calendar-event.ts";
import type {
  CalendarEventCopy,
  CalendarEventGroup,
  GroupRevision,
  ICalUId,
  TimeWindow,
} from "./calendar-event.ts";

export const CopyChange = Schema.TaggedUnion({
  Upsert: { event: CalendarEventData, contentHash: Schema.String },
  Remove: { graphEventId: GraphEventId },
});

export type CopyChange = typeof CopyChange.Type;

export interface CopyRef {
  readonly memberId: UserId;
  readonly graphEventId: GraphEventId;
}

export interface CalendarEventStoreApi {
  readonly apply: (
    memberId: UserId,
    changes: ReadonlyArray<CopyChange>,
    at: DateTime.Utc,
  ) => Effect.Effect<ReadonlyArray<ICalUId>>;
  readonly storedIn: (
    memberId: UserId,
    window: TimeWindow,
  ) => Effect.Effect<ReadonlyArray<CalendarEventCopy>>;
  readonly storedOfSeries: (
    memberId: UserId,
    seriesMasterId: GraphEventId,
  ) => Effect.Effect<ReadonlyArray<CalendarEventCopy>>;
  readonly copyRefs: (iCalUId: ICalUId) => Effect.Effect<ReadonlyArray<CopyRef>>;
  readonly groups: (
    iCalUIds: ReadonlyArray<ICalUId>,
  ) => Effect.Effect<ReadonlyArray<CalendarEventGroup>>;
  readonly revisions: (window: TimeWindow) => Effect.Effect<ReadonlyArray<GroupRevision>>;
  readonly forgetEndedBefore: (at: DateTime.Utc) => Effect.Effect<number>;
}

export class CalendarEventStore extends Context.Service<
  CalendarEventStore,
  CalendarEventStoreApi
>()("meeting-assistant/core/calendar/CalendarEventStore") {}

import { Schema } from "effect";

export const CalendarSyncState = Schema.Literals([
  "waiting_for_connection",
  "starting",
  "current",
  "failing",
]);

export type CalendarSyncState = typeof CalendarSyncState.Type;

export class CalendarSyncStatus extends Schema.Class<
  CalendarSyncStatus,
  { readonly brand: unique symbol }
>("CalendarSyncStatus")({
  state: CalendarSyncState,
  changeNotifications: Schema.Boolean,
  lastSyncedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  detail: Schema.NullOr(Schema.String),
}) {}

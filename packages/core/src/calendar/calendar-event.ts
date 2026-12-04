import type { UserId } from "@meeting-assistant/domain/identity/user";
import { Schema } from "effect";
import type { DateTime } from "effect";

export const ICalUId = Schema.NonEmptyString.pipe(Schema.brand("ICalUId"));

export type ICalUId = typeof ICalUId.Type;

export const GraphEventId = Schema.NonEmptyString.pipe(Schema.brand("GraphEventId"));

export type GraphEventId = typeof GraphEventId.Type;

export const SubscriptionId = Schema.NonEmptyString.pipe(Schema.brand("SubscriptionId"));

export type SubscriptionId = typeof SubscriptionId.Type;

export const DeltaCursor = Schema.NonEmptyString.pipe(Schema.brand("DeltaCursor"));

export type DeltaCursor = typeof DeltaCursor.Type;

export const EventResponse = Schema.Literals([
  "none",
  "organizer",
  "tentative",
  "accepted",
  "declined",
  "not_responded",
]);

export type EventResponse = typeof EventResponse.Type;

export const EventKind = Schema.Literals(["single", "occurrence", "exception"]);

export type EventKind = typeof EventKind.Type;

export const EventPerson = Schema.Struct({ name: Schema.String, address: Schema.String });

export type EventPerson = typeof EventPerson.Type;

export const EventAttendee = Schema.Struct({
  name: Schema.String,
  address: Schema.String,
  kind: Schema.Literals(["required", "optional", "resource"]),
  response: EventResponse,
  respondedAt: Schema.Option(Schema.DateTimeUtc),
});

export type EventAttendee = typeof EventAttendee.Type;

export const CalendarEventData = Schema.Struct({
  graphEventId: GraphEventId,
  iCalUId: ICalUId,
  kind: EventKind,
  seriesMasterId: Schema.Option(GraphEventId),
  subject: Schema.Option(Schema.String),
  startsAt: Schema.DateTimeUtc,
  endsAt: Schema.DateTimeUtc,
  allDay: Schema.Boolean,
  cancelled: Schema.Boolean,
  isPrivate: Schema.Boolean,
  organizer: Schema.Option(EventPerson),
  isOrganizer: Schema.Boolean,
  response: EventResponse,
  respondedAt: Schema.Option(Schema.DateTimeUtc),
  attendees: Schema.Array(EventAttendee),
  onlineMeetingUrl: Schema.Option(Schema.String),
  location: Schema.Option(Schema.String),
  bodyUrls: Schema.Array(Schema.String),
  lastModifiedAt: Schema.DateTimeUtc,
});

export type CalendarEventData = typeof CalendarEventData.Type;

export interface CalendarEventCopy extends CalendarEventData {
  readonly memberId: UserId;
}

export interface CalendarEventGroup {
  readonly iCalUId: ICalUId;
  readonly revision: number;
  readonly copies: ReadonlyArray<CalendarEventCopy>;
}

export interface GroupRevision {
  readonly iCalUId: ICalUId;
  readonly revision: number;
}

export interface TimeWindow {
  readonly from: DateTime.Utc;
  readonly to: DateTime.Utc;
}

export const ReconciliationHorizon = Schema.Literals(["near", "far"]);

export type ReconciliationHorizon = typeof ReconciliationHorizon.Type;

import { FetchedEvent, GraphEventId, ICalUId } from "@meeting-assistant/core/calendar";
import type {
  CalendarEventData,
  EventAttendee,
  EventKind,
  EventPerson,
  EventResponse,
} from "@meeting-assistant/core/calendar";
import { DateTime, Option, Result, Schema } from "effect";

import { GraphResponseError } from "./graph.errors.ts";

const Text = Schema.optional(Schema.NullOr(Schema.String));

const Flag = Schema.optional(Schema.NullOr(Schema.Boolean));

const DateTimeTimeZone = Schema.Struct({ dateTime: Schema.String, timeZone: Text });

const EmailAddress = Schema.Struct({ name: Text, address: Text });

const Recipient = Schema.Struct({ emailAddress: Schema.optional(Schema.NullOr(EmailAddress)) });

const ResponseStatus = Schema.Struct({ response: Text, time: Text });

const Attendee = Schema.Struct({
  type: Text,
  status: Schema.optional(Schema.NullOr(ResponseStatus)),
  emailAddress: Schema.optional(Schema.NullOr(EmailAddress)),
});

export const GraphEvent = Schema.Struct({
  id: GraphEventId,
  iCalUId: Text,
  type: Schema.String,
  seriesMasterId: Text,
  subject: Text,
  start: DateTimeTimeZone,
  end: DateTimeTimeZone,
  isAllDay: Flag,
  isCancelled: Flag,
  isOrganizer: Flag,
  sensitivity: Text,
  organizer: Schema.optional(Schema.NullOr(Recipient)),
  responseStatus: Schema.optional(Schema.NullOr(ResponseStatus)),
  attendees: Schema.optional(Schema.NullOr(Schema.Array(Attendee))),
  onlineMeeting: Schema.optional(Schema.NullOr(Schema.Struct({ joinUrl: Text }))),
  onlineMeetingUrl: Text,
  location: Schema.optional(Schema.NullOr(Schema.Struct({ displayName: Text }))),
  body: Schema.optional(Schema.NullOr(Schema.Struct({ contentType: Text, content: Text }))),
  lastModifiedDateTime: Schema.String,
});

export type GraphEvent = typeof GraphEvent.Type;

const BODY_URL_LIMIT = 50;

const UTC_ZONES = new Set(["utc", "etc/utc", "coordinated universal time"]);

const present = (value: string | null | undefined): Option.Option<string> =>
  Option.filter(Option.fromNullishOr(value?.trim()), (text) => text.length > 0);

const withMillis = (value: string) => value.trim().replace(/(\.\d{3})\d+/, "$1");

export const instantOf = (value: string): Option.Option<DateTime.Utc> =>
  Option.map(DateTime.make(withMillis(value)), DateTime.toUtc);

const wallClockOf = (value: typeof DateTimeTimeZone.Type): Option.Option<DateTime.Utc> => {
  const dateTime = withMillis(value.dateTime);
  const zone = present(value.timeZone);

  if (Option.isNone(zone) || UTC_ZONES.has(zone.value.toLowerCase())) return instantOf(dateTime);

  return Option.map(
    DateTime.makeZoned(dateTime, { timeZone: zone.value, adjustForTimeZone: true }),
    DateTime.toUtc,
  );
};

const NEVER_RESPONDED = "0001-01-01";

const respondedAtOf = (status: typeof ResponseStatus.Type | null | undefined) =>
  Option.flatMap(
    Option.filter(present(status?.time), (time) => !time.startsWith(NEVER_RESPONDED)),
    instantOf,
  );

const responses: ReadonlyMap<string, EventResponse> = new Map([
  ["none", "none"],
  ["organizer", "organizer"],
  ["tentativelyAccepted", "tentative"],
  ["accepted", "accepted"],
  ["declined", "declined"],
  ["notResponded", "not_responded"],
]);

const responseOf = (status: typeof ResponseStatus.Type | null | undefined): EventResponse =>
  responses.get(status?.response ?? "none") ?? "none";

const kinds: ReadonlyMap<string, EventKind> = new Map([
  ["singleInstance", "single"],
  ["occurrence", "occurrence"],
  ["exception", "exception"],
]);

const attendeeKinds: ReadonlyMap<string, EventAttendee["kind"]> = new Map([
  ["required", "required"],
  ["optional", "optional"],
  ["resource", "resource"],
]);

const personOf = (email: typeof EmailAddress.Type | null | undefined): Option.Option<EventPerson> =>
  Option.map(present(email?.address), (address) => ({
    name: Option.getOrElse(present(email?.name), () => address),
    address: address.toLowerCase(),
  }));

const attendeesOf = (attendees: GraphEvent["attendees"]): ReadonlyArray<EventAttendee> =>
  (attendees ?? []).flatMap((attendee) =>
    Option.match(personOf(attendee.emailAddress), {
      onNone: () => [],
      onSome: (person) => [
        {
          ...person,
          kind: attendeeKinds.get(attendee.type ?? "required") ?? "required",
          response: responseOf(attendee.status),
          respondedAt: respondedAtOf(attendee.status),
        },
      ],
    }),
  );

const HTML_ENTITIES: ReadonlyArray<readonly [RegExp, string]> = [
  [/&quot;/g, '"'],
  [/&#39;/g, "'"],
  [/&lt;/g, "<"],
  [/&gt;/g, ">"],
  [/&nbsp;/g, " "],
  [/&amp;/g, "&"],
];

const URL_PATTERN = /https:\/\/[^\s"'<>()[\]{}|\\^`]+/gi;

const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

export const bodyUrlsOf = (body: GraphEvent["body"]): ReadonlyArray<string> => {
  const content = body?.content ?? "";

  const text =
    body?.contentType?.toLowerCase() === "html"
      ? HTML_ENTITIES.reduce(
          (decoded, [entity, character]) => decoded.replace(entity, character),
          content,
        )
      : content;

  const urls = (text.match(URL_PATTERN) ?? []).map((url) => url.replace(TRAILING_PUNCTUATION, ""));

  return [...new Set(urls)].slice(0, BODY_URL_LIMIT);
};

const required = <A>(value: Option.Option<A>, field: string, id: string) =>
  Option.match(value, {
    onNone: () =>
      Result.fail(new GraphResponseError({ target: `event ${id}`, cause: `unreadable ${field}` })),
    onSome: (found) => Result.succeed(found),
  });

const decodeICalUId = Schema.decodeUnknownOption(ICalUId);

const decodeGraphEventId = Schema.decodeUnknownOption(GraphEventId);

export const fetchedEventOf = (raw: GraphEvent): Result.Result<FetchedEvent, GraphResponseError> =>
  Result.gen(function* () {
    const graphEventId = raw.id;

    if (raw.type === "seriesMaster")
      return FetchedEvent.cases.SeriesMaster.make({ id: graphEventId });

    const kind = yield* required(Option.fromNullishOr(kinds.get(raw.type)), "type", raw.id);
    const iCalUId = yield* required(decodeICalUId(raw.iCalUId), "iCalUId", raw.id);
    const startsAt = yield* required(wallClockOf(raw.start), "start", raw.id);
    const endsAt = yield* required(wallClockOf(raw.end), "end", raw.id);

    const lastModifiedAt = yield* required(
      instantOf(raw.lastModifiedDateTime),
      "lastModifiedDateTime",
      raw.id,
    );

    const isPrivate = raw.sensitivity === "private";

    const event: CalendarEventData = {
      graphEventId,
      iCalUId,
      kind,
      seriesMasterId: Option.flatMap(present(raw.seriesMasterId), decodeGraphEventId),
      subject: isPrivate ? Option.none() : present(raw.subject),
      startsAt,
      endsAt,
      allDay: raw.isAllDay ?? false,
      cancelled: raw.isCancelled ?? false,
      isPrivate,
      organizer: personOf(raw.organizer?.emailAddress),
      isOrganizer: raw.isOrganizer ?? false,
      response: responseOf(raw.responseStatus),
      respondedAt: respondedAtOf(raw.responseStatus),
      attendees: attendeesOf(raw.attendees),
      onlineMeetingUrl: Option.orElse(present(raw.onlineMeeting?.joinUrl), () =>
        present(raw.onlineMeetingUrl),
      ),
      location: present(raw.location?.displayName),
      bodyUrls: bodyUrlsOf(raw.body),
      lastModifiedAt,
    };

    return FetchedEvent.cases.Found.make({ event });
  });

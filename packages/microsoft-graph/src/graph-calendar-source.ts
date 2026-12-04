import {
  CalendarSource,
  CalendarSourceError,
  DeltaCursor,
  DeltaCursorExpiredError,
  FetchedEvent,
  GraphEventId,
} from "@meeting-assistant/core/calendar";
import type { CalendarEventData, DeltaPage, TimeWindow } from "@meeting-assistant/core/calendar";
import type { EntraObjectId } from "@meeting-assistant/core/organization";
import { DateTime, Effect, Layer, Option, Predicate, Result, Schema } from "effect";
import { HttpClientRequest } from "effect/http";

import { GraphClient, graphUrl } from "./graph-client.ts";
import type { GraphError } from "./graph-client.ts";
import { fetchedEventOf, GraphEvent } from "./graph-event.ts";
import { decodeReply } from "./graph-http.ts";
import { GraphResponseError } from "./graph.errors.ts";
import type { GraphRequestError } from "./graph.errors.ts";

const PAGE_SIZE = "100";

const PREFER = 'outlook.timezone="UTC", outlook.body-content-type="text"';

const MAILBOX_MISSING = new Set([
  "MailboxNotEnabledForRESTAPI",
  "ErrorInvalidUser",
  "ResourceNotFound",
]);

const DELTA_EXPIRED = new Set(["syncStateNotFound", "syncStateInvalid", "resyncRequired"]);

const RemovedItem = Schema.Struct({
  id: GraphEventId,
  "@removed": Schema.Struct({ reason: Schema.optional(Schema.String) }),
});

const UnreadableItem = Schema.Struct({ id: GraphEventId });

const DeltaItems = Schema.Array(Schema.Union([RemovedItem, GraphEvent, UnreadableItem]));

const isRemoved = Schema.is(RemovedItem);

const decodeDeltaCursor = Schema.decodeUnknownOption(DeltaCursor);

const isMailboxMissing = (error: GraphRequestError) =>
  error.code !== null && MAILBOX_MISSING.has(error.code);

const isEventMissing = (error: GraphRequestError) =>
  error.status === 404 && !isMailboxMissing(error);

const isDeltaExpired = (error: GraphError) =>
  Predicate.isTagged(error, "GraphRequestError") &&
  (error.status === 410 || (error.code !== null && DELTA_EXPIRED.has(error.code)));

const isGraphEvent = Schema.is(GraphEvent);

const foundEvent = (fetched: FetchedEvent): Option.Option<CalendarEventData> =>
  FetchedEvent.match(fetched, {
    Found: ({ event }) => Option.some(event),
    SeriesMaster: () => Option.none(),
    NotFound: () => Option.none(),
  });

const changeOf = (item: (typeof DeltaItems.Type)[number]): Option.Option<CalendarEventData> =>
  isRemoved(item) || !isGraphEvent(item)
    ? Option.none()
    : Result.match(fetchedEventOf(item), { onFailure: () => Option.none(), onSuccess: foundEvent });

const mailboxPath = (mailbox: EntraObjectId, rest: string) =>
  `users/${encodeURIComponent(mailbox)}/${rest}`;

const windowParams = (window: TimeWindow) => ({
  startDateTime: DateTime.formatIso(window.from),
  endDateTime: DateTime.formatIso(window.to),
});

const sourceError =
  (mailbox: EntraObjectId) =>
  (error: GraphError): CalendarSourceError => {
    if (Predicate.isTagged(error, "GraphResponseError")) {
      return new CalendarSourceError({
        mailbox,
        reason: "unavailable",
        retryable: false,
        cause: error,
      });
    }

    if (isMailboxMissing(error) || error.status === 404) {
      return new CalendarSourceError({
        mailbox,
        reason: "no_mailbox",
        retryable: false,
        cause: error,
      });
    }

    if (error.status === 403) {
      return new CalendarSourceError({
        mailbox,
        reason: "forbidden",
        retryable: false,
        cause: error,
      });
    }

    return new CalendarSourceError({
      mailbox,
      reason: "unavailable",
      retryable: error.retryable,
      cause: error,
    });
  };

const eventsOf = (raws: ReadonlyArray<GraphEvent>) =>
  Effect.forEach(raws, (raw) => Effect.fromResult(fetchedEventOf(raw))).pipe(
    Effect.map((fetched) => fetched.flatMap((item) => Option.toArray(foundEvent(item)))),
  );

const layer = Layer.effect(
  CalendarSource,
  Effect.gen(function* () {
    const graph = yield* GraphClient;

    const request = (url: string, prefer = PREFER) =>
      HttpClientRequest.get(url, { headers: { Prefer: prefer } });

    const listEvents = (mailbox: EntraObjectId, url: string) =>
      graph.list(request(url)).pipe(
        Effect.map(({ items }) => items),
        decodeReply(Schema.Array(GraphEvent), url),
        Effect.flatMap(eventsOf),
        Effect.mapError(sourceError(mailbox)),
      );

    const getEvent = Effect.fn("GraphCalendarSource.getEvent")(function* (
      mailbox: EntraObjectId,
      id: GraphEventId,
    ) {
      const url = graphUrl(mailboxPath(mailbox, `events/${encodeURIComponent(id)}`));

      return yield* graph.send(request(url)).pipe(
        decodeReply(GraphEvent, url),
        Effect.flatMap((raw) => Effect.fromResult(fetchedEventOf(raw))),
        Effect.catchTag("GraphRequestError", (error) =>
          isEventMissing(error)
            ? Effect.succeed(FetchedEvent.cases.NotFound.make({}))
            : Effect.fail(sourceError(mailbox)(error)),
        ),
        Effect.mapError((error) =>
          Predicate.isTagged(error, "CalendarSourceError") ? error : sourceError(mailbox)(error),
        ),
      );
    });

    const listWindow = Effect.fn("GraphCalendarSource.listWindow")(function* (
      mailbox: EntraObjectId,
      window: TimeWindow,
    ) {
      return yield* listEvents(
        mailbox,
        graphUrl(mailboxPath(mailbox, "calendarView"), {
          ...windowParams(window),
          $top: PAGE_SIZE,
        }),
      );
    });

    const listOccurrences = Effect.fn("GraphCalendarSource.listOccurrences")(function* (
      mailbox: EntraObjectId,
      seriesMasterId: GraphEventId,
      window: TimeWindow,
    ) {
      return yield* listEvents(
        mailbox,
        graphUrl(mailboxPath(mailbox, `events/${encodeURIComponent(seriesMasterId)}/instances`), {
          ...windowParams(window),
          $top: PAGE_SIZE,
        }),
      );
    });

    const readChanges = Effect.fn("GraphCalendarSource.readChanges")(function* (
      mailbox: EntraObjectId,
      window: TimeWindow,
      cursor: Option.Option<DeltaCursor>,
    ) {
      const url = Option.getOrElse(cursor, () =>
        graphUrl(mailboxPath(mailbox, "calendarView/delta"), windowParams(window)),
      );

      const listing = yield* graph
        .list(request(url, `${PREFER}, odata.maxpagesize=${PAGE_SIZE}`))
        .pipe(
          Effect.mapError((error) =>
            isDeltaExpired(error)
              ? new DeltaCursorExpiredError({ mailbox })
              : sourceError(mailbox)(error),
          ),
        );

      const items = yield* Effect.succeed(listing.items).pipe(
        decodeReply(DeltaItems, url),
        Effect.mapError(sourceError(mailbox)),
      );

      const nextCursor = yield* Effect.fromOption(
        Option.flatMap(listing.deltaLink, decodeDeltaCursor),
      ).pipe(
        Effect.mapError((cause) =>
          sourceError(mailbox)(new GraphResponseError({ target: url, cause })),
        ),
      );

      const latest = new Map<GraphEventId, Option.Option<CalendarEventData>>();

      for (const item of items) latest.set(item.id, changeOf(item));

      const page: DeltaPage = {
        changed: [...latest.values()].flatMap(Option.toArray),
        removed: [...latest].flatMap(([id, event]) => (Option.isNone(event) ? [id] : [])),
        cursor: nextCursor,
        fullListing: Option.isNone(cursor),
      };

      return page;
    });

    return CalendarSource.of({ getEvent, listWindow, listOccurrences, readChanges });
  }),
).pipe(Layer.provide(GraphClient.layer));

export const GraphCalendarSource = { layer };

import { assert, describe, it } from "@effect/vitest";
import {
  CalendarSource,
  DeltaCursor,
  FetchedEvent,
  GraphEventId,
} from "@meeting-assistant/core/calendar";
import type {
  CalendarSourceError,
  DeltaCursorExpiredError,
  TimeWindow,
} from "@meeting-assistant/core/calendar";
import { EntraObjectId } from "@meeting-assistant/core/organization";
import { DateTime, Duration, Effect, Fiber, Layer, Option, Predicate } from "effect";
import { TestClock } from "effect/testing";

import { GraphCalendarSource } from "./graph-calendar-source.ts";
import {
  cancelledEvent,
  googleMeetInvite,
  mailbox,
  occurrence,
  removed,
  seriesMaster,
  seriesMasterId,
  teamsMeeting,
} from "./graph-fixtures.ts";
import { appLayer, graphError, ok, scriptedHttp } from "./scripted-http.ts";
import type { Answer } from "./scripted-http.ts";

const owner = EntraObjectId.make(mailbox);

const window: TimeWindow = {
  from: DateTime.makeUnsafe("2026-12-07T00:00:00Z"),
  to: DateTime.makeUnsafe("2026-12-22T00:00:00Z"),
};

const withSource = <A, E>(
  graph: ReadonlyArray<Answer>,
  body: Effect.Effect<A, E, CalendarSource>,
) =>
  Effect.gen(function* () {
    const http = yield* scriptedHttp({ graph });

    const fiber = yield* Effect.forkChild(
      body.pipe(
        Effect.provide(GraphCalendarSource.layer.pipe(Layer.provide([appLayer, http.layer]))),
      ),
    );

    yield* TestClock.adjust(Duration.minutes(5));
    const result = yield* Fiber.join(fiber);

    return { result, sent: yield* http.graphSent };
  });

const eventId = GraphEventId.make(
  "AAMkAGVmMDEzMTM4LTZmYWUtNDdkNC1hMDZiLTU1OGY5OTZhYmY4OABGAAAAAAAiQ8W967B7TKBjgx9rVEURBwAiIsqMbYjsT5e-T7KzowPTAAAAAAENAAAiIsqMbYjsT5e-T7KzowPTAAAa_WKzAAA=",
);

const foundId = (fetched: FetchedEvent) =>
  FetchedEvent.match(fetched, {
    Found: ({ event }) => `Found ${event.graphEventId}`,
    SeriesMaster: ({ id }) => `SeriesMaster ${id}`,
    NotFound: () => "NotFound",
  });

const reasonOf = (error: CalendarSourceError | DeltaCursorExpiredError) =>
  Predicate.isTagged(error, "CalendarSourceError")
    ? `${error.reason} retryable=${String(error.retryable)}`
    : error._tag;

describe("GraphCalendarSource.getEvent", () => {
  it.effect("reads one event of a mailbox in UTC with a text body", () =>
    Effect.gen(function* () {
      const { result, sent } = yield* withSource(
        [ok(teamsMeeting)],
        CalendarSource.use((source) => source.getEvent(owner, eventId)),
      );

      assert.strictEqual(foundId(result), `Found ${eventId}`);
      assert.strictEqual(
        sent[0]?.url.href,
        `https://graph.microsoft.com/v1.0/users/${mailbox}/events/${encodeURIComponent(eventId)}`,
      );
      assert.strictEqual(
        sent[0]?.headers["prefer"],
        'outlook.timezone="UTC", outlook.body-content-type="text"',
      );
    }),
  );

  it.effect("says NotFound when the event is gone from the mailbox", () =>
    Effect.gen(function* () {
      const { result } = yield* withSource(
        [graphError(404, "ErrorItemNotFound")],
        CalendarSource.use((source) => source.getEvent(owner, eventId)),
      );

      assert.strictEqual(foundId(result), "NotFound");
    }),
  );

  it.effect("names the series master instead of reading it as an event", () =>
    Effect.gen(function* () {
      const { result } = yield* withSource(
        [ok(seriesMaster)],
        CalendarSource.use((source) => source.getEvent(owner, GraphEventId.make(seriesMasterId))),
      );

      assert.strictEqual(foundId(result), `SeriesMaster ${seriesMasterId}`);
    }),
  );

  it.effect("tells a person without an Exchange mailbox from a missing event", () =>
    Effect.gen(function* () {
      const { result } = yield* withSource(
        [graphError(404, "MailboxNotEnabledForRESTAPI")],
        CalendarSource.use((source) => Effect.flip(source.getEvent(owner, eventId))),
      );

      assert.strictEqual(reasonOf(result), "no_mailbox retryable=false");
    }),
  );

  it.effect("reports a mailbox the app may not read", () =>
    Effect.gen(function* () {
      const { result } = yield* withSource(
        [graphError(403, "ErrorAccessDenied")],
        CalendarSource.use((source) => Effect.flip(source.getEvent(owner, eventId))),
      );

      assert.strictEqual(reasonOf(result), "forbidden retryable=false");
    }),
  );

  it.effect("asks for a retry later when Graph stays unavailable", () =>
    Effect.gen(function* () {
      const { result, sent } = yield* withSource(
        Array(5).fill(graphError(503, "serviceNotAvailable")),
        CalendarSource.use((source) => Effect.flip(source.getEvent(owner, eventId))),
      );

      assert.strictEqual(sent.length, 5);
      assert.strictEqual(reasonOf(result), "unavailable retryable=true");
    }),
  );
});

describe("GraphCalendarSource.listWindow", () => {
  it.effect("reads every page of the calendar view of a window", () =>
    Effect.gen(function* () {
      const next = `https://graph.microsoft.com/v1.0/users/${mailbox}/calendarView?$skiptoken=page2`;

      const { result, sent } = yield* withSource(
        [ok({ value: [teamsMeeting], "@odata.nextLink": next }), ok({ value: [googleMeetInvite] })],
        CalendarSource.use((source) => source.listWindow(owner, window)),
      );

      assert.deepStrictEqual(
        result.map((event) => event.graphEventId),
        [teamsMeeting.id, googleMeetInvite.id],
      );
      const first = sent[0]?.url;
      assert.strictEqual(first?.pathname, `/v1.0/users/${mailbox}/calendarView`);
      assert.strictEqual(first?.searchParams.get("startDateTime"), "2026-12-07T00:00:00.000Z");
      assert.strictEqual(first?.searchParams.get("endDateTime"), "2026-12-22T00:00:00.000Z");
      assert.strictEqual(first?.searchParams.get("$top"), "100");
      assert.strictEqual(sent[1]?.url.href, next);
    }),
  );

  it.effect("calls a person without a mailbox no_mailbox", () =>
    Effect.gen(function* () {
      const { result } = yield* withSource(
        [graphError(404, "ResourceNotFound")],
        CalendarSource.use((source) => Effect.flip(source.listWindow(owner, window))),
      );

      assert.strictEqual(reasonOf(result), "no_mailbox retryable=false");
    }),
  );
});

describe("GraphCalendarSource.listOccurrences", () => {
  it.effect("reads the occurrences of a series in a window", () =>
    Effect.gen(function* () {
      const { result, sent } = yield* withSource(
        [ok({ value: [occurrence] })],
        CalendarSource.use((source) =>
          source.listOccurrences(owner, GraphEventId.make(seriesMasterId), window),
        ),
      );

      assert.deepStrictEqual(
        result.map((event) => event.kind),
        ["occurrence"],
      );
      assert.strictEqual(
        sent[0]?.url.pathname,
        `/v1.0/users/${mailbox}/events/${encodeURIComponent(seriesMasterId)}/instances`,
      );
    }),
  );
});

describe("GraphCalendarSource.readChanges", () => {
  const deltaLink = `https://graph.microsoft.com/v1.0/users/${mailbox}/calendarView/delta?$deltatoken=round2`;

  it.effect("lists the whole window the first time and keeps the delta link", () =>
    Effect.gen(function* () {
      const next = `https://graph.microsoft.com/v1.0/users/${mailbox}/calendarView/delta?$skiptoken=page2`;

      const { result, sent } = yield* withSource(
        [
          ok({ value: [teamsMeeting], "@odata.nextLink": next }),
          ok({ value: [cancelledEvent], "@odata.deltaLink": deltaLink }),
        ],
        CalendarSource.use((source) => source.readChanges(owner, window, Option.none())),
      );

      assert.deepStrictEqual(
        result.changed.map((event) => [event.graphEventId, event.cancelled]),
        [
          [teamsMeeting.id, false],
          [cancelledEvent.id, true],
        ],
      );
      assert.deepStrictEqual(result.removed, []);
      assert.strictEqual(result.cursor, deltaLink);
      assert.isTrue(result.fullListing);
      const first = sent[0]?.url;
      assert.strictEqual(first?.pathname, `/v1.0/users/${mailbox}/calendarView/delta`);
      assert.strictEqual(first?.searchParams.get("startDateTime"), "2026-12-07T00:00:00.000Z");
      assert.strictEqual(
        sent[0]?.headers["prefer"],
        'outlook.timezone="UTC", outlook.body-content-type="text", odata.maxpagesize=100',
      );
      assert.strictEqual(sent[1]?.url.href, next);
    }),
  );

  it.effect("asks for removed events to be fetched by id and never calls them cancelled", () =>
    Effect.gen(function* () {
      const cursor = DeltaCursor.make(deltaLink);
      const later = `${deltaLink}3`;

      const { result, sent } = yield* withSource(
        [
          ok({
            value: [removed("AAMkAGMoved="), seriesMaster, teamsMeeting, removed(teamsMeeting.id)],
            "@odata.deltaLink": later,
          }),
        ],
        CalendarSource.use((source) => source.readChanges(owner, window, Option.some(cursor))),
      );

      assert.deepStrictEqual(result.changed, []);
      assert.deepStrictEqual(result.removed, [
        GraphEventId.make("AAMkAGMoved="),
        GraphEventId.make(seriesMasterId),
        GraphEventId.make(teamsMeeting.id),
      ]);
      assert.strictEqual(result.cursor, later);
      assert.isFalse(result.fullListing);
      assert.strictEqual(sent[0]?.url.href, deltaLink);
    }),
  );

  it.effect("signals a restart when Graph no longer knows the delta link", () =>
    Effect.gen(function* () {
      const { result } = yield* withSource(
        [graphError(410, "syncStateNotFound")],
        CalendarSource.use((source) =>
          Effect.flip(source.readChanges(owner, window, Option.some(DeltaCursor.make(deltaLink)))),
        ),
      );

      assert.strictEqual(result._tag, "DeltaCursorExpiredError");
    }),
  );

  it.effect("signals a restart for an expired sync state reported without 410", () =>
    Effect.gen(function* () {
      const { result } = yield* withSource(
        [graphError(400, "syncStateNotFound")],
        CalendarSource.use((source) =>
          Effect.flip(source.readChanges(owner, window, Option.some(DeltaCursor.make(deltaLink)))),
        ),
      );

      assert.strictEqual(result._tag, "DeltaCursorExpiredError");
    }),
  );
});

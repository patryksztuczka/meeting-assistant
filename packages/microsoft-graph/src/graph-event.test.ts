import { assert, describe, it } from "@effect/vitest";
import { FetchedEvent, GraphEventId } from "@meeting-assistant/core/calendar";
import type { CalendarEventData } from "@meeting-assistant/core/calendar";
import { DateTime, Option, Result, Schema } from "effect";

import { bodyUrlsOf, fetchedEventOf, GraphEvent } from "./graph-event.ts";
import {
  cancelledEvent,
  exception,
  googleMeetInvite,
  graphEvent,
  meetUrl,
  occurrence,
  privateEvent,
  seriesMaster,
  seriesMasterId,
  shortTeamsLinkInBody,
  teamsJoinUrl,
  teamsMeeting,
  teamsShortUrl,
} from "./graph-fixtures.ts";
import type { Fields } from "./graph-fixtures.ts";

const fetched = (raw: Fields) => fetchedEventOf(Schema.decodeUnknownSync(GraphEvent)(raw));

const eventOf = (raw: Fields): CalendarEventData => {
  const result = fetched(raw);

  assert.isTrue(Result.isSuccess(result));

  return FetchedEvent.match(Result.getOrThrow(result), {
    Found: ({ event }) => event,
    SeriesMaster: () => assert.fail("expected an event, got a series master"),
    NotFound: () => assert.fail("expected an event, got NotFound"),
  });
};

const at = (iso: string) => DateTime.makeUnsafe(iso);

describe("fetchedEventOf", () => {
  it("keeps the Teams join link of an online meeting and the organizer's own copy", () => {
    const event = eventOf(teamsMeeting);

    assert.deepStrictEqual(event.onlineMeetingUrl, Option.some(teamsJoinUrl));
    assert.deepStrictEqual(event.bodyUrls, [teamsJoinUrl]);
    assert.isTrue(event.isOrganizer);
    assert.strictEqual(event.response, "organizer");
    assert.deepStrictEqual(event.respondedAt, Option.none());
  });

  it("keeps a Google Meet link in the location and the links in the text body", () => {
    const event = eventOf(googleMeetInvite);

    assert.deepStrictEqual(event.location, Option.some(meetUrl));
    assert.deepStrictEqual(event.bodyUrls, [
      meetUrl,
      "https://tel.meet/abc-defg-hij?pin=123456789",
    ]);
    assert.deepStrictEqual(event.onlineMeetingUrl, Option.none());
    assert.deepStrictEqual(
      event.organizer,
      Option.some({ name: "Gail Partner", address: "gail@partner.example" }),
    );
    assert.strictEqual(event.response, "accepted");
    assert.deepStrictEqual(event.respondedAt, Option.some(at("2026-12-01T12:30:00Z")));
  });

  it("finds a short Teams link in the body of an invite with no online meeting", () => {
    const event = eventOf(shortTeamsLinkInBody);

    assert.deepStrictEqual(event.bodyUrls, [teamsShortUrl]);
    assert.deepStrictEqual(event.onlineMeetingUrl, Option.none());
    assert.deepStrictEqual(event.location, Option.none());
  });

  it("maps times, identifiers and attendees with their responses", () => {
    const event = eventOf(graphEvent());

    assert.strictEqual(event.kind, "single");
    assert.strictEqual(
      event.iCalUId,
      "040000008200E00074C5B7101A82E00800000000D3D70B8A6A17D70100000000000000001000000074665914A06C3F49BB4B7D7EEE4304DA",
    );
    assert.deepStrictEqual(event.startsAt, at("2026-12-07T09:00:00Z"));
    assert.deepStrictEqual(event.endsAt, at("2026-12-07T10:00:00Z"));
    assert.deepStrictEqual(event.lastModifiedAt, at("2026-12-02T09:15:30.765Z"));
    assert.deepStrictEqual(event.subject, Option.some("Sprint planning"));
    assert.strictEqual(event.response, "not_responded");
    assert.deepStrictEqual(event.attendees, [
      {
        name: "Ben Example",
        address: "ben@contoso.com",
        kind: "required",
        response: "accepted",
        respondedAt: Option.some(at("2026-12-01T10:00:00Z")),
      },
      {
        name: "Cara Example",
        address: "cara@contoso.com",
        kind: "optional",
        response: "none",
        respondedAt: Option.none(),
      },
    ]);
    assert.deepStrictEqual(
      event.organizer,
      Option.some({ name: "Ana Example", address: "ana@contoso.com" }),
    );
  });

  it("keeps no subject for a private event", () => {
    const event = eventOf(privateEvent);

    assert.isTrue(event.isPrivate);
    assert.deepStrictEqual(event.subject, Option.none());
  });

  it("marks a cancelled event", () => {
    assert.isTrue(eventOf(cancelledEvent).cancelled);
  });

  it("keeps an occurrence and an exception with their series master", () => {
    const first = eventOf(occurrence);
    const moved = eventOf(exception);

    assert.strictEqual(first.kind, "occurrence");
    assert.strictEqual(moved.kind, "exception");
    assert.deepStrictEqual(first.seriesMasterId, Option.some(seriesMasterId));
    assert.deepStrictEqual(moved.seriesMasterId, Option.some(seriesMasterId));
    assert.notStrictEqual(first.iCalUId, moved.iCalUId);
  });

  it("reports a series master by id instead of as an event", () => {
    const result = fetched(seriesMaster);

    assert.deepStrictEqual(
      result,
      Result.succeed(
        FetchedEvent.cases.SeriesMaster.make({ id: GraphEventId.make(seriesMasterId) }),
      ),
    );
  });

  it("converts a start in a named time zone to UTC", () => {
    const event = eventOf(
      graphEvent({
        start: { dateTime: "2026-07-07T09:00:00.0000000", timeZone: "Europe/Warsaw" },
        end: { dateTime: "2026-07-07T10:00:00.0000000", timeZone: "Europe/Warsaw" },
      }),
    );

    assert.deepStrictEqual(event.startsAt, at("2026-07-07T07:00:00Z"));
    assert.deepStrictEqual(event.endsAt, at("2026-07-07T08:00:00Z"));
  });

  it("refuses an event whose time zone it cannot read", () => {
    const result = fetched(
      graphEvent({
        start: { dateTime: "2026-07-07T09:00:00.0000000", timeZone: "Pacific Standard Time" },
      }),
    );

    assert.isTrue(Result.isFailure(result));
  });

  it("refuses an event without an iCalUId", () => {
    assert.isTrue(Result.isFailure(fetched(graphEvent({ iCalUId: null }))));
  });
});

describe("bodyUrlsOf", () => {
  it("decodes links in an HTML body and keeps each once", () => {
    assert.deepStrictEqual(
      bodyUrlsOf({
        contentType: "html",
        content:
          '<a href="https://example.com/a?x=1&amp;y=2">https://example.com/a?x=1&amp;y=2</a> <a href="http://insecure.example.com">x</a>',
      }),
      ["https://example.com/a?x=1&y=2"],
    );
  });

  it("keeps at most 50 links", () => {
    const content = Array.from({ length: 60 }, (_, n) => `https://example.com/${n}`).join(" ");

    assert.strictEqual(bodyUrlsOf({ contentType: "text", content }).length, 50);
  });
});

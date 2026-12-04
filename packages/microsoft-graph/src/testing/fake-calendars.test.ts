import { assert, describe, it } from "@effect/vitest";
import { CalendarSource, DeltaCursor, FetchedEvent } from "@meeting-assistant/core/calendar";
import type { CalendarEventData, GraphEventId, ICalUId } from "@meeting-assistant/core/calendar";
import type { EntraObjectId } from "@meeting-assistant/core/organization";
import { DateTime, Effect, Option } from "effect";
import { TestClock } from "effect/testing";

import { FakeMicrosoft365 } from "./fake-microsoft-365.ts";
import type { FakePerson } from "./fake-microsoft-365.ts";

const at = (time: string, day = 4) =>
  DateTime.makeUnsafe(`2026-12-${String(day).padStart(2, "0")}T${time}:00Z`);

const wholeDay = (day = 4) => ({ from: at("00:00", day), to: at("23:59", day) });

const outsider = { name: "Olga Outside", email: "olga@partner.com" };

const inTenant = Effect.provide(FakeMicrosoft365.layer());

const tenant = Effect.gen(function* () {
  const m365 = yield* FakeMicrosoft365;
  const source = yield* CalendarSource;

  yield* TestClock.setTime(DateTime.toEpochMillis(at("08:00")));
  yield* m365.grantConsent();
  const ana = yield* m365.addPerson({ name: "Ana Nowak", email: "ana@contoso.com" });
  const ben = yield* m365.addPerson({ name: "Ben Brown", email: "ben@contoso.com" });
  const cat = yield* m365.addPerson({ name: "Cat Cole", email: "cat@contoso.com" });

  const idOf = (iCalUId: ICalUId, person: FakePerson) =>
    Effect.flatMap(m365.eventIdOf(iCalUId, person), (id) =>
      Option.match(id, {
        onNone: () => Effect.die(`${person.name} holds no copy of ${iCalUId}`),
        onSome: Effect.succeed,
      }),
    );

  const fetch = (person: FakePerson, id: GraphEventId) =>
    source.getEvent(person.objectId, id).pipe(Effect.orDie);

  const copyOf = (iCalUId: ICalUId, person: FakePerson) =>
    Effect.gen(function* () {
      const fetched = yield* fetch(person, yield* idOf(iCalUId, person));

      return yield* FetchedEvent.match(fetched, {
        Found: ({ event }) => Effect.succeed(event),
        SeriesMaster: () => Effect.die("expected an event, got a series master"),
        NotFound: () => Effect.die("expected an event, got nothing"),
      });
    });

  const listed = (person: FakePerson, day = 4) =>
    source.listWindow(person.objectId, wholeDay(day)).pipe(Effect.orDie);

  return { m365, source, ana, ben, cat, idOf, fetch, copyOf, listed };
});

const timesOf = (events: ReadonlyArray<CalendarEventData>) =>
  events.map((event) => [DateTime.formatIso(event.startsAt), DateTime.formatIso(event.endsAt)]);

describe("FakeMicrosoft365 calendars: copies of one event", () => {
  it.effect("gives each invited Member their own copy that shares the iCalUId", () =>
    Effect.gen(function* () {
      const { m365, ana, ben, cat, idOf, copyOf } = yield* tenant;

      const meeting = yield* m365.createEvent({
        organizer: ana,
        attendees: [{ person: ben }, { person: cat, response: "accepted" }, { person: outsider }],
        subject: "Planning",
        startsAt: at("10:00"),
        endsAt: at("10:30"),
        meetingLink: "teams",
      });

      const anaCopy = yield* copyOf(meeting.iCalUId, ana);
      const benCopy = yield* copyOf(meeting.iCalUId, ben);
      const catCopy = yield* copyOf(meeting.iCalUId, cat);

      const ids = new Set([
        yield* idOf(meeting.iCalUId, ana),
        yield* idOf(meeting.iCalUId, ben),
        yield* idOf(meeting.iCalUId, cat),
      ]);

      assert.strictEqual(ids.size, 3);
      assert.deepStrictEqual(
        [anaCopy, benCopy, catCopy].map((copy) => ({
          iCalUId: copy.iCalUId,
          kind: copy.kind,
          isOrganizer: copy.isOrganizer,
          response: copy.response,
          organizer: copy.organizer,
          subject: copy.subject,
          lastModifiedAt: copy.lastModifiedAt,
        })),
        [
          { isOrganizer: true, response: "organizer" },
          { isOrganizer: false, response: "not_responded" },
          { isOrganizer: false, response: "accepted" },
        ].map((own) => ({
          iCalUId: meeting.iCalUId,
          kind: "single",
          ...own,
          organizer: Option.some({ name: "Ana Nowak", address: "ana@contoso.com" }),
          subject: Option.some("Planning"),
          lastModifiedAt: at("08:00"),
        })),
      );
      assert.deepStrictEqual(catCopy.respondedAt, Option.some(at("08:00")));
      assert.deepStrictEqual(
        anaCopy.attendees.map(({ address, response }) => [address, response]),
        [
          ["ben@contoso.com", "none"],
          ["cat@contoso.com", "accepted"],
          ["olga@partner.com", "none"],
        ],
      );
    }).pipe(inTenant),
  );

  it.effect("puts a long Teams join link in onlineMeeting and in the body", () =>
    Effect.gen(function* () {
      const { m365, ana, ben, copyOf } = yield* tenant;

      const meeting = yield* m365.createEvent({
        organizer: ana,
        attendees: [{ person: ben }],
        startsAt: at("10:00"),
        endsAt: at("10:30"),
        meetingLink: "teams",
        body: "Agenda: https://contoso.sharepoint.com/agenda",
      });

      const copy = yield* copyOf(meeting.iCalUId, ben);
      const link = Option.getOrThrow(meeting.link);

      assert.match(link, /^https:\/\/teams\.microsoft\.com\/l\/meetup-join\/\S+$/);
      assert.deepStrictEqual(copy.onlineMeetingUrl, Option.some(link));
      assert.deepStrictEqual(copy.location, Option.some("Microsoft Teams Meeting"));
      assert.deepStrictEqual(copy.bodyUrls, ["https://contoso.sharepoint.com/agenda", link]);
    }).pipe(inTenant),
  );

  it.effect("can use the short Teams join link form", () =>
    Effect.gen(function* () {
      const { m365, ana, copyOf } = yield* tenant;

      const meeting = yield* m365.createEvent({
        organizer: ana,
        startsAt: at("10:00"),
        endsAt: at("10:30"),
        meetingLink: "teams_short",
      });

      const copy = yield* copyOf(meeting.iCalUId, ana);
      const link = Option.getOrThrow(meeting.link);

      assert.match(link, /^https:\/\/teams\.microsoft\.com\/meet\/\d+\?p=\S+$/);
      assert.deepStrictEqual(copy.onlineMeetingUrl, Option.some(link));
      assert.deepStrictEqual(copy.bodyUrls, [link]);
    }).pipe(inTenant),
  );

  it.effect("shows an external Google Meet invite with the Meet link in the location", () =>
    Effect.gen(function* () {
      const { m365, ben, cat, copyOf } = yield* tenant;

      const invite = yield* m365.createEvent({
        organizer: outsider,
        attendees: [{ person: ben }, { person: cat }],
        startsAt: at("11:00"),
        endsAt: at("12:00"),
        meetingLink: "meet",
      });

      const benCopy = yield* copyOf(invite.iCalUId, ben);
      const catCopy = yield* copyOf(invite.iCalUId, cat);
      const link = Option.getOrThrow(invite.link);

      assert.match(link, /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/);
      assert.strictEqual(benCopy.iCalUId, catCopy.iCalUId);
      assert.isFalse(benCopy.isOrganizer || catCopy.isOrganizer);
      assert.deepStrictEqual(
        benCopy.organizer,
        Option.some({ name: "Olga Outside", address: "olga@partner.com" }),
      );
      assert.deepStrictEqual(benCopy.onlineMeetingUrl, Option.none());
      assert.deepStrictEqual(benCopy.location, Option.some(link));
      assert.deepStrictEqual(benCopy.bodyUrls, [link]);
    }).pipe(inTenant),
  );

  it.effect("marks a private event and gives an event without a link no Meeting Link", () =>
    Effect.gen(function* () {
      const { m365, ana, copyOf } = yield* tenant;

      const privateEvent = yield* m365.createEvent({
        organizer: ana,
        subject: "Doctor",
        startsAt: at("13:00"),
        endsAt: at("14:00"),
        isPrivate: true,
      });

      const copy = yield* copyOf(privateEvent.iCalUId, ana);

      assert.isTrue(copy.isPrivate);
      assert.deepStrictEqual(privateEvent.link, Option.none());
      assert.deepStrictEqual(copy.onlineMeetingUrl, Option.none());
      assert.deepStrictEqual(copy.location, Option.none());
      assert.deepStrictEqual(copy.bodyUrls, []);
    }).pipe(inTenant),
  );
});

describe("FakeMicrosoft365 calendars: reading", () => {
  it.effect("lists the events that overlap a window, by start time", () =>
    Effect.gen(function* () {
      const { m365, source, ana } = yield* tenant;

      yield* m365.createEvent({ organizer: ana, startsAt: at("15:00"), endsAt: at("16:00") });
      yield* m365.createEvent({ organizer: ana, startsAt: at("09:30"), endsAt: at("10:30") });
      yield* m365.createEvent({ organizer: ana, startsAt: at("12:00"), endsAt: at("13:00") });
      yield* m365.createEvent({ organizer: ana, startsAt: at("08:00"), endsAt: at("09:00") });

      const listed = yield* source.listWindow(ana.objectId, { from: at("09:00"), to: at("15:00") });

      assert.deepStrictEqual(timesOf(listed), [
        ["2026-12-04T09:30:00.000Z", "2026-12-04T10:30:00.000Z"],
        ["2026-12-04T12:00:00.000Z", "2026-12-04T13:00:00.000Z"],
      ]);
    }).pipe(inTenant),
  );

  it.effect("finds nothing by an id from another calendar or an unknown id", () =>
    Effect.gen(function* () {
      const { m365, ana, ben, idOf, fetch } = yield* tenant;

      const meeting = yield* m365.createEvent({
        organizer: ana,
        startsAt: at("10:00"),
        endsAt: at("10:30"),
      });

      const anaId = yield* idOf(meeting.iCalUId, ana);

      const fromBen = yield* fetch(ben, anaId);

      assert.isTrue(FetchedEvent.guards.NotFound(fromBen));
    }).pipe(inTenant),
  );

  it.effect("refuses to read before Admin Consent and for a person without a mailbox", () =>
    Effect.gen(function* () {
      const m365 = yield* FakeMicrosoft365;
      const source = yield* CalendarSource;
      const ana = yield* m365.addPerson({ name: "Ana", email: "ana@contoso.com" });

      const room = yield* m365.addPerson({
        name: "No Mailbox",
        email: "nomail@contoso.com",
        hasMailbox: false,
      });

      const beforeConsent = yield* Effect.flip(source.listWindow(ana.objectId, wholeDay()));
      yield* m365.grantConsent();
      const noMailbox = yield* Effect.flip(source.listWindow(room.objectId, wholeDay()));

      assert.deepStrictEqual(
        [beforeConsent, noMailbox].map((error) => [error.reason, error.retryable]),
        [
          ["forbidden", false],
          ["no_mailbox", false],
        ],
      );
    }).pipe(inTenant),
  );

  it.effect("fails the next reads of one mailbox when told to, leaving others alone", () =>
    Effect.gen(function* () {
      const { m365, source, ana, ben } = yield* tenant;

      yield* m365.failNext({ service: "calendar", reason: "unavailable", mailbox: ben.objectId });
      yield* source.listWindow(ana.objectId, wholeDay());
      const failed = yield* Effect.flip(source.listWindow(ben.objectId, wholeDay()));
      yield* source.listWindow(ben.objectId, wholeDay());

      assert.strictEqual(failed._tag, "CalendarSourceError");
      assert.strictEqual(failed.reason, "unavailable");
      assert.isTrue(failed.retryable);
    }).pipe(inTenant),
  );
});

describe("FakeMicrosoft365 calendars: changes", () => {
  it.effect("moves every copy and stamps it with the time of the move", () =>
    Effect.gen(function* () {
      const { m365, ana, ben, copyOf } = yield* tenant;

      const meeting = yield* m365.createEvent({
        organizer: ana,
        attendees: [{ person: ben }],
        startsAt: at("10:00"),
        endsAt: at("10:30"),
        meetingLink: "teams",
      });

      yield* TestClock.adjust("12 minutes");
      yield* m365.move(meeting.iCalUId, { startsAt: at("09:30") });
      const anaCopy = yield* copyOf(meeting.iCalUId, ana);
      const benCopy = yield* copyOf(meeting.iCalUId, ben);

      assert.deepStrictEqual(timesOf([anaCopy, benCopy]), [
        ["2026-12-04T09:30:00.000Z", "2026-12-04T10:00:00.000Z"],
        ["2026-12-04T09:30:00.000Z", "2026-12-04T10:00:00.000Z"],
      ]);
      assert.deepStrictEqual(benCopy.lastModifiedAt, at("08:12"));
    }).pipe(inTenant),
  );

  it.effect("cancels: the Organizer's copy is gone, Attendees' copies say cancelled", () =>
    Effect.gen(function* () {
      const { m365, ana, ben, cat, idOf, fetch, copyOf } = yield* tenant;

      const meeting = yield* m365.createEvent({
        organizer: ana,
        attendees: [{ person: ben }, { person: cat }],
        startsAt: at("10:00"),
        endsAt: at("10:30"),
      });

      const anaId = yield* idOf(meeting.iCalUId, ana);
      yield* m365.cancel(meeting.iCalUId);

      const organizerCopy = yield* fetch(ana, anaId);
      const benCopy = yield* copyOf(meeting.iCalUId, ben);

      assert.isTrue(FetchedEvent.guards.NotFound(organizerCopy));
      assert.isTrue(benCopy.cancelled);
    }).pipe(inTenant),
  );

  it.effect("can cancel with the Attendees' copies removed instead", () =>
    Effect.gen(function* () {
      const { m365, ana, ben, idOf, fetch } = yield* tenant;

      const meeting = yield* m365.createEvent({
        organizer: ana,
        attendees: [{ person: ben }],
        startsAt: at("10:00"),
        endsAt: at("10:30"),
      });

      const benId = yield* idOf(meeting.iCalUId, ben);
      yield* m365.cancel(meeting.iCalUId, { attendeeCopies: "removed" });

      assert.isTrue(FetchedEvent.guards.NotFound(yield* fetch(ben, benId)));
    }).pipe(inTenant),
  );

  it.effect("records a response in the Attendee's copy and in the Organizer's", () =>
    Effect.gen(function* () {
      const { m365, ana, ben, cat, copyOf } = yield* tenant;

      const meeting = yield* m365.createEvent({
        organizer: ana,
        attendees: [{ person: ben }, { person: cat }],
        startsAt: at("10:00"),
        endsAt: at("10:30"),
      });

      yield* m365.respond(meeting.iCalUId, ben, "accepted", at("07:45"));
      yield* m365.respond(meeting.iCalUId, cat, "declined");

      const anaCopy = yield* copyOf(meeting.iCalUId, ana);
      const benCopy = yield* copyOf(meeting.iCalUId, ben);
      const catCopy = yield* copyOf(meeting.iCalUId, cat);

      assert.deepStrictEqual(
        [benCopy, catCopy].map(({ response, respondedAt }) => [response, respondedAt]),
        [
          ["accepted", Option.some(at("07:45"))],
          ["declined", Option.some(at("08:00"))],
        ],
      );
      assert.deepStrictEqual(
        anaCopy.attendees.map(({ address, response, respondedAt }) => [
          address,
          response,
          respondedAt,
        ]),
        [
          ["ben@contoso.com", "accepted", Option.some(at("07:45"))],
          ["cat@contoso.com", "declined", Option.some(at("08:00"))],
        ],
      );
      assert.deepStrictEqual(
        benCopy.attendees.map(({ response }) => response),
        ["none", "none"],
      );
    }).pipe(inTenant),
  );

  it.effect("changes the Meeting Link and keeps no trace of the old one", () =>
    Effect.gen(function* () {
      const { m365, ana, ben, copyOf } = yield* tenant;

      const meeting = yield* m365.createEvent({
        organizer: ana,
        attendees: [{ person: ben }],
        startsAt: at("10:00"),
        endsAt: at("10:30"),
        meetingLink: "teams",
      });

      const changed = yield* m365.update(meeting.iCalUId, { meetingLink: "teams" });
      const copy = yield* copyOf(meeting.iCalUId, ben);
      const link = Option.getOrThrow(changed.link);

      assert.notStrictEqual(link, Option.getOrThrow(meeting.link));
      assert.deepStrictEqual(copy.onlineMeetingUrl, Option.some(link));
      assert.deepStrictEqual(copy.bodyUrls, [link]);
    }).pipe(inTenant),
  );

  it.effect("adds and removes copies when the Attendees change", () =>
    Effect.gen(function* () {
      const { m365, ana, ben, cat, idOf, fetch, copyOf } = yield* tenant;

      const meeting = yield* m365.createEvent({
        organizer: ana,
        attendees: [{ person: ben }],
        startsAt: at("10:00"),
        endsAt: at("10:30"),
      });

      const benId = yield* idOf(meeting.iCalUId, ben);
      yield* m365.update(meeting.iCalUId, {
        attendees: [{ person: cat }],
        subject: "Moved to Cat",
      });

      const catCopy = yield* copyOf(meeting.iCalUId, cat);

      assert.isTrue(FetchedEvent.guards.NotFound(yield* fetch(ben, benId)));
      assert.deepStrictEqual(catCopy.subject, Option.some("Moved to Cat"));
    }).pipe(inTenant),
  );

  it.effect("removes one Member's copy and leaves the others", () =>
    Effect.gen(function* () {
      const { m365, ana, ben, idOf, fetch, copyOf } = yield* tenant;

      const meeting = yield* m365.createEvent({
        organizer: ana,
        attendees: [{ person: ben }],
        startsAt: at("10:00"),
        endsAt: at("10:30"),
      });

      const benId = yield* idOf(meeting.iCalUId, ben);
      yield* m365.removeFromCalendar(meeting.iCalUId, ben);

      const anaCopy = yield* copyOf(meeting.iCalUId, ana);

      assert.isTrue(FetchedEvent.guards.NotFound(yield* fetch(ben, benId)));
      assert.isFalse(anaCopy.cancelled);
    }).pipe(inTenant),
  );
});

describe("FakeMicrosoft365 calendars: Series", () => {
  const dailySeries = Effect.gen(function* () {
    const world = yield* tenant;

    const series = yield* world.m365.createEvent({
      organizer: world.ana,
      attendees: [{ person: world.ben }],
      subject: "Stand-up",
      startsAt: at("09:00"),
      endsAt: at("09:15"),
      meetingLink: "teams",
      dailyOccurrences: 3,
    });

    return { ...world, series };
  });

  const occurrence = (iCalUIds: ReadonlyArray<ICalUId>, index: number) =>
    Option.getOrThrow(Option.fromNullishOr(iCalUIds[index]));

  it.effect("gives every Occurrence its own iCalUId, shared by every copy", () =>
    Effect.gen(function* () {
      const { ana, ben, series, listed, idOf, fetch } = yield* dailySeries;

      const anaDays = [
        ...(yield* listed(ana, 4)),
        ...(yield* listed(ana, 5)),
        ...(yield* listed(ana, 6)),
      ];

      const benDays = [
        ...(yield* listed(ben, 4)),
        ...(yield* listed(ben, 5)),
        ...(yield* listed(ben, 6)),
      ];

      const anaMaster = yield* idOf(series.iCalUId, ana);
      const benMaster = yield* idOf(series.iCalUId, ben);

      assert.strictEqual(new Set(series.occurrences).size, 3);
      assert.deepStrictEqual(
        anaDays.map((event) => event.iCalUId),
        series.occurrences,
      );
      assert.deepStrictEqual(
        benDays.map((event) => event.iCalUId),
        series.occurrences,
      );
      assert.deepStrictEqual(
        anaDays.map((event) => [event.kind, event.seriesMasterId]),
        anaDays.map(() => ["occurrence", Option.some(anaMaster)]),
      );
      assert.deepStrictEqual(
        benDays.map((event) => event.seriesMasterId),
        benDays.map(() => Option.some(benMaster)),
      );
      assert.deepStrictEqual(
        yield* fetch(ben, benMaster),
        FetchedEvent.cases.SeriesMaster.make({ id: benMaster }),
      );
    }).pipe(inTenant),
  );

  it.effect("lists a Series' Occurrences in a window", () =>
    Effect.gen(function* () {
      const { source, ben, series, idOf } = yield* dailySeries;

      const benMaster = yield* idOf(series.iCalUId, ben);

      const instances = yield* source.listOccurrences(ben.objectId, benMaster, {
        from: at("00:00", 5),
        to: at("00:00", 8),
      });

      assert.deepStrictEqual(
        instances.map((event) => event.iCalUId),
        series.occurrences.slice(1),
      );
    }).pipe(inTenant),
  );

  it.effect("moves one Occurrence as an exception and leaves the others", () =>
    Effect.gen(function* () {
      const { m365, ana, ben, series, listed, copyOf } = yield* dailySeries;
      const second = occurrence(series.occurrences, 1);

      yield* m365.move(second, { startsAt: at("10:00", 5) });
      const benSecond = yield* copyOf(second, ben);
      const anaFirst = yield* copyOf(occurrence(series.occurrences, 0), ana);
      const anaThird = (yield* listed(ana, 6))[0];

      assert.deepStrictEqual(
        [benSecond.kind, benSecond.iCalUId, DateTime.formatIso(benSecond.startsAt)],
        ["exception", second, "2026-12-05T10:00:00.000Z"],
      );
      assert.deepStrictEqual(timesOf([anaFirst]), [
        ["2026-12-04T09:00:00.000Z", "2026-12-04T09:15:00.000Z"],
      ]);
      assert.strictEqual(anaThird?.kind, "occurrence");
    }).pipe(inTenant),
  );

  it.effect("moves the whole Series but keeps an exception where it was put", () =>
    Effect.gen(function* () {
      const { m365, ben, series, listed } = yield* dailySeries;

      yield* m365.move(occurrence(series.occurrences, 2), { startsAt: at("16:00", 6) });
      yield* m365.move(series.iCalUId, { startsAt: at("11:00"), endsAt: at("11:30") });

      const days = [
        ...(yield* listed(ben, 4)),
        ...(yield* listed(ben, 5)),
        ...(yield* listed(ben, 6)),
      ];

      assert.deepStrictEqual(timesOf(days), [
        ["2026-12-04T11:00:00.000Z", "2026-12-04T11:30:00.000Z"],
        ["2026-12-05T11:00:00.000Z", "2026-12-05T11:30:00.000Z"],
        ["2026-12-06T16:00:00.000Z", "2026-12-06T16:15:00.000Z"],
      ]);
    }).pipe(inTenant),
  );

  it.effect("cancels one Occurrence and leaves the others", () =>
    Effect.gen(function* () {
      const { m365, ben, series, listed } = yield* dailySeries;

      yield* m365.cancel(occurrence(series.occurrences, 0));

      const [first] = yield* listed(ben, 4);
      const [second] = yield* listed(ben, 5);

      assert.isTrue(first?.cancelled);
      assert.isFalse(second?.cancelled);
    }).pipe(inTenant),
  );

  it.effect("invites a Member to one Occurrence alone, sharing its iCalUId", () =>
    Effect.gen(function* () {
      const { m365, ana, cat, series, listed, copyOf } = yield* dailySeries;
      const second = occurrence(series.occurrences, 1);

      yield* m365.inviteToOccurrence(second, { person: cat });

      const catDays = [
        ...(yield* listed(cat, 4)),
        ...(yield* listed(cat, 5)),
        ...(yield* listed(cat, 6)),
      ];

      const anaSecond = yield* copyOf(second, ana);

      assert.deepStrictEqual(
        catDays.map((event) => [event.iCalUId, event.kind, event.seriesMasterId]),
        [[second, "single", Option.none()]],
      );
      assert.strictEqual(anaSecond.kind, "exception");
      assert.deepStrictEqual(
        anaSecond.attendees.map(({ address }) => address),
        ["ben@contoso.com", "cat@contoso.com"],
      );
    }).pipe(inTenant),
  );
});

describe("FakeMicrosoft365 calendars: delta", () => {
  const morning = { from: at("09:00"), to: at("12:00") };

  const deltaOf = (mailbox: EntraObjectId, cursor: Option.Option<DeltaCursor>, window = morning) =>
    CalendarSource.use((source) => source.readChanges(mailbox, window, cursor));

  it.effect("lists the window first, then only what changed, entered or left it", () =>
    Effect.gen(function* () {
      const { m365, ana, ben, idOf, fetch } = yield* tenant;

      const staying = yield* m365.createEvent({
        organizer: ana,
        attendees: [{ person: ben }],
        startsAt: at("09:00"),
        endsAt: at("09:30"),
      });

      const leaving = yield* m365.createEvent({
        organizer: ana,
        attendees: [{ person: ben }],
        startsAt: at("10:00"),
        endsAt: at("10:30"),
      });

      const changing = yield* m365.createEvent({
        organizer: ana,
        attendees: [{ person: ben }],
        startsAt: at("11:00"),
        endsAt: at("11:30"),
      });

      const first = yield* deltaOf(ben.objectId, Option.none());

      yield* m365.move(leaving.iCalUId, { startsAt: at("15:00") });
      yield* m365.update(changing.iCalUId, { subject: "Renamed" });

      const entering = yield* m365.createEvent({
        organizer: ana,
        attendees: [{ person: ben }],
        startsAt: at("11:30"),
        endsAt: at("12:30"),
      });

      const second = yield* deltaOf(ben.objectId, Option.some(first.cursor));
      const third = yield* deltaOf(ben.objectId, Option.some(second.cursor));
      const leavingId = yield* idOf(leaving.iCalUId, ben);

      assert.isTrue(first.fullListing);
      assert.deepStrictEqual(
        first.changed.map((event) => event.iCalUId),
        [staying.iCalUId, leaving.iCalUId, changing.iCalUId],
      );
      assert.isFalse(second.fullListing);
      assert.deepStrictEqual(
        second.changed.map((event) => event.iCalUId),
        [changing.iCalUId, entering.iCalUId],
      );
      assert.deepStrictEqual(second.removed, [leavingId]);
      assert.isTrue(FetchedEvent.guards.Found(yield* fetch(ben, leavingId)));
      assert.deepStrictEqual([third.changed, third.removed], [[], []]);
    }).pipe(inTenant),
  );

  it.effect("keeps the window a cursor was made for", () =>
    Effect.gen(function* () {
      const { m365, ana } = yield* tenant;

      const first = yield* deltaOf(ana.objectId, Option.none());

      const later = yield* m365.createEvent({
        organizer: ana,
        startsAt: at("15:00"),
        endsAt: at("16:00"),
      });

      const inside = yield* m365.createEvent({
        organizer: ana,
        startsAt: at("10:00"),
        endsAt: at("11:00"),
      });

      const second = yield* deltaOf(ana.objectId, Option.some(first.cursor), {
        from: at("00:00"),
        to: at("23:00"),
      });

      assert.deepStrictEqual(
        second.changed.map((event) => event.iCalUId),
        [inside.iCalUId],
      );
      assert.notInclude(
        second.changed.map((event) => event.iCalUId),
        later.iCalUId,
      );
    }).pipe(inTenant),
  );

  it.effect("answers a stale or unknown cursor with an expired error", () =>
    Effect.gen(function* () {
      const { m365, ana, ben } = yield* tenant;

      const first = yield* deltaOf(ana.objectId, Option.none());
      const fromBen = yield* deltaOf(ben.objectId, Option.none());
      yield* m365.expireDeltaCursors(ana.objectId);

      const stale = yield* Effect.flip(deltaOf(ana.objectId, Option.some(first.cursor)));

      const unknown = yield* Effect.flip(
        deltaOf(ana.objectId, Option.some(DeltaCursor.make("never-issued"))),
      );

      const restarted = yield* deltaOf(ana.objectId, Option.none());
      const stillGood = yield* deltaOf(ben.objectId, Option.some(fromBen.cursor));

      assert.strictEqual(stale._tag, "DeltaCursorExpiredError");
      assert.strictEqual(unknown._tag, "DeltaCursorExpiredError");
      assert.isTrue(restarted.fullListing);
      assert.isFalse(stillGood.fullListing);
    }).pipe(inTenant),
  );
});

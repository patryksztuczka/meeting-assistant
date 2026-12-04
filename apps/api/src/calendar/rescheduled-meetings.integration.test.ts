import { assert, layer } from "@effect/vitest";
import type { User } from "@meeting-assistant/domain/identity/user";
import type { Meeting } from "@meeting-assistant/domain/meetings/meeting";
import { FakeMicrosoft365 } from "@meeting-assistant/microsoft-graph/testing";
import type { FakeEvent } from "@meeting-assistant/microsoft-graph/testing";
import { DateTime, Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";

import { ApiTestLayer } from "../testing/api-harness.ts";
import { CalendarWorld } from "../testing/calendar-world.ts";

const ana = { name: "Ana Nowak", email: "ana@contoso.example" };

const ben = { name: "Ben Kowal", email: "ben@contoso.example" };

const at = (iso: string) => DateTime.makeUnsafe(iso);

const clock = (time: DateTime.Utc) => DateTime.formatIso(time).slice(0, 16);

const WorldLayer = CalendarWorld.layer([ana, ben]).pipe(Layer.provideMerge(ApiTestLayer));

const teamsMeeting = (startsAt: string, endsAt: string) =>
  Effect.flatMap(FakeMicrosoft365, (microsoft) =>
    microsoft.createEvent({
      organizer: ana,
      attendees: [{ person: ben, response: "accepted" }],
      subject: "Planning",
      startsAt: at(startsAt),
      endsAt: at(endsAt),
      meetingLink: "teams",
    }),
  );

const startTimesOf = (event: FakeEvent) =>
  Effect.flatMap(CalendarWorld, (world) => world.botStarts).pipe(
    Effect.map((starts) =>
      starts
        .filter((start) => Option.contains(event.link, start.link))
        .map((start) => clock(start.at)),
    ),
  );

const meetingsOn = (owner: User, day: string) =>
  Effect.flatMap(CalendarWorld, (world) =>
    world.listMeetings(owner, at(`${day}T00:00:00.000Z`), at(`${day}T23:59:59.000Z`)),
  );

const onlyMeeting = (owner: User, day: string) =>
  Effect.gen(function* () {
    const world = yield* CalendarWorld;
    const [meeting, ...others] = yield* meetingsOn(owner, day);

    assert.isDefined(meeting);
    assert.deepStrictEqual(others, []);

    return yield* world.getMeeting(owner, meeting.id);
  });

const historyOf = (meeting: Meeting) =>
  meeting.botSessions.map((session) => session.history.map((entry) => entry.text));

const moved = (hours: number, minutes: number, day: string) =>
  Effect.gen(function* () {
    const world = yield* CalendarWorld;
    const microsoft = yield* FakeMicrosoft365;
    const later = (clockTime: string) => at(`${day}T${clockTime}:00.000Z`);

    yield* world.begin(later("06:00"));

    const event = yield* teamsMeeting(`${day}T10:00:00.000Z`, `${day}T10:30:00.000Z`);
    const startsAt = DateTime.add(later("10:00"), { hours, minutes });

    yield* world.runUntil(later("09:42"));
    yield* microsoft.move(event.iCalUId, { startsAt });
    yield* world.runUntil(DateTime.add(startsAt, { minutes: 5 }));

    return {
      event,
      startsAt,
      meeting: yield* onlyMeeting(yield* world.userOf(ana), day),
    };
  });

layer(WorldLayer, { excludeTestServices: true })("Rescheduled and cancelled meetings", (it) => {
  it.effect(
    "moved 60 minutes later: no Notetaker at the old time, a Notetaker at the new time",
    () =>
      Effect.gen(function* () {
        const { event, meeting } = yield* moved(1, 0, "2027-03-01");

        assert.deepStrictEqual(yield* startTimesOf(event), ["2027-03-01T10:59"]);
        assert.deepStrictEqual(historyOf(meeting), [
          [
            "Notetaker scheduled from the calendar.",
            "Moved from 10:00 to 11:00; the Notetaker joins at 10:59.",
            "The Notetaker is starting.",
            "The Notetaker is waiting in the lobby to be let in.",
          ],
        ]);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect(
    "moved 30 minutes later: no Notetaker at the old time, a Notetaker at the new time",
    () =>
      Effect.gen(function* () {
        const { event, meeting } = yield* moved(0, 30, "2027-03-08");

        assert.deepStrictEqual(yield* startTimesOf(event), ["2027-03-08T10:29"]);
        assert.strictEqual(clock(meeting.startsAt), "2027-03-08T10:30");
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("moved 30 minutes earlier: a Notetaker at the new time", () =>
    Effect.gen(function* () {
      const world = yield* CalendarWorld;
      const microsoft = yield* FakeMicrosoft365;

      yield* world.begin(at("2027-03-15T06:00:00.000Z"));

      const event = yield* teamsMeeting("2027-03-15T10:00:00.000Z", "2027-03-15T10:30:00.000Z");

      yield* world.runUntil(at("2027-03-15T08:00:00.000Z"));
      yield* microsoft.move(event.iCalUId, { startsAt: at("2027-03-15T09:30:00.000Z") });
      yield* world.runUntil(at("2027-03-15T10:05:00.000Z"));

      assert.deepStrictEqual(yield* startTimesOf(event), ["2027-03-15T09:29"]);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect(
    "moved 30 minutes earlier with the Change notification dropped: a Notetaker at the new time",
    () =>
      Effect.gen(function* () {
        const world = yield* CalendarWorld;
        const microsoft = yield* FakeMicrosoft365;

        yield* world.begin(at("2027-03-22T06:00:00.000Z"));

        const event = yield* teamsMeeting("2027-03-22T10:00:00.000Z", "2027-03-22T10:30:00.000Z");

        yield* world.runUntil(at("2027-03-22T09:08:00.000Z"));
        yield* microsoft.dropNotifications(true);
        yield* microsoft.move(event.iCalUId, { startsAt: at("2027-03-22T09:30:00.000Z") });
        yield* world.runUntil(at("2027-03-22T10:05:00.000Z"));
        yield* microsoft.dropNotifications(false);

        assert.deepStrictEqual(yield* startTimesOf(event), ["2027-03-22T09:29"]);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("moved 5 minutes before the start: no Notetaker at the old time", () =>
    Effect.gen(function* () {
      const world = yield* CalendarWorld;
      const microsoft = yield* FakeMicrosoft365;

      yield* world.begin(at("2027-03-29T06:00:00.000Z"));

      const event = yield* teamsMeeting("2027-03-29T10:00:00.000Z", "2027-03-29T10:30:00.000Z");

      yield* world.runUntil(at("2027-03-29T09:55:00.000Z"));
      yield* microsoft.move(event.iCalUId, { startsAt: at("2027-03-29T10:30:00.000Z") });
      yield* world.runUntil(at("2027-03-29T10:35:00.000Z"));

      const meeting = yield* onlyMeeting(yield* world.userOf(ana), "2027-03-29");

      assert.deepStrictEqual(yield* startTimesOf(event), ["2027-03-29T10:29"]);
      assert.include(
        historyOf(meeting).flat(),
        "Moved from 10:00 to 10:30; the Notetaker joins at 10:29.",
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("moved 5 minutes before the start with the Change notification dropped", () =>
    Effect.gen(function* () {
      const world = yield* CalendarWorld;
      const microsoft = yield* FakeMicrosoft365;

      yield* world.begin(at("2027-04-05T06:00:00.000Z"));

      const event = yield* teamsMeeting("2027-04-05T10:00:00.000Z", "2027-04-05T10:30:00.000Z");

      yield* world.runUntil(at("2027-04-05T09:56:00.000Z"));
      yield* microsoft.dropNotifications(true);
      yield* microsoft.move(event.iCalUId, { startsAt: at("2027-04-05T10:30:00.000Z") });
      yield* world.runUntil(at("2027-04-05T10:35:00.000Z"));
      yield* microsoft.dropNotifications(false);

      assert.deepStrictEqual(yield* startTimesOf(event), ["2027-04-05T10:29"]);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("cancelled: no Notetaker", () =>
    Effect.gen(function* () {
      const world = yield* CalendarWorld;
      const microsoft = yield* FakeMicrosoft365;

      yield* world.begin(at("2027-04-12T06:00:00.000Z"));

      const event = yield* teamsMeeting("2027-04-12T10:00:00.000Z", "2027-04-12T10:30:00.000Z");

      yield* world.runUntil(at("2027-04-12T09:00:00.000Z"));
      yield* microsoft.cancel(event.iCalUId);
      yield* world.runUntil(at("2027-04-12T10:30:00.000Z"));

      const meeting = yield* onlyMeeting(yield* world.userOf(ana), "2027-04-12");

      assert.deepStrictEqual(yield* startTimesOf(event), []);
      assert.deepStrictEqual(
        meeting.botSessions.map((session) => session.state),
        ["cancelled"],
      );
      assert.strictEqual(meeting.summary, "The meeting was cancelled in the calendar.");
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect("one Occurrence of a daily Series moved: only that Occurrence changes", () =>
    Effect.gen(function* () {
      const world = yield* CalendarWorld;
      const microsoft = yield* FakeMicrosoft365;

      yield* world.begin(at("2027-04-19T06:00:00.000Z"));

      const series = yield* microsoft.createEvent({
        organizer: ana,
        attendees: [{ person: ben, response: "accepted" }],
        subject: "Daily",
        startsAt: at("2027-04-19T09:00:00.000Z"),
        endsAt: at("2027-04-19T09:15:00.000Z"),
        meetingLink: "teams",
        dailyOccurrences: 3,
      });

      const second = series.occurrences[1];

      assert.isDefined(second);

      yield* world.runUntil(at("2027-04-19T07:00:00.000Z"));
      yield* microsoft.move(second, { startsAt: at("2027-04-20T11:00:00.000Z") });
      yield* world.runUntil(at("2027-04-21T09:05:00.000Z"));

      const owner = yield* world.userOf(ana);

      const meetings = yield* world.listMeetings(
        owner,
        at("2027-04-19T00:00:00.000Z"),
        at("2027-04-22T00:00:00.000Z"),
      );

      const reasons = yield* Effect.forEach(meetings, (summary) =>
        Effect.map(world.getMeeting(owner, summary.id), (meeting) =>
          meeting.botSessions.flatMap((session) => session.history.map((entry) => entry.reason)),
        ),
      );

      assert.deepStrictEqual(
        meetings.map((meeting) => clock(meeting.startsAt)),
        ["2027-04-19T09:00", "2027-04-20T11:00", "2027-04-21T09:00"],
      );
      assert.deepStrictEqual(
        reasons.map((entries) => entries.includes("rescheduled")),
        [false, true, false],
      );
      assert.deepStrictEqual(
        (yield* world.botStarts)
          .filter((start) => Option.contains(series.link, start.link))
          .map((start) => clock(start.at)),
        ["2027-04-19T08:59", "2027-04-20T10:59", "2027-04-21T08:59"],
      );
    }).pipe(Effect.provide(TestClock.layer())),
  );

  it.effect(
    "a Meeting whose Notetaker was not let in gets a new one when the meeting moves later",
    () =>
      Effect.gen(function* () {
        const world = yield* CalendarWorld;
        const microsoft = yield* FakeMicrosoft365;

        yield* world.begin(at("2027-04-26T06:00:00.000Z"));

        const event = yield* teamsMeeting("2027-04-26T10:00:00.000Z", "2027-04-26T11:00:00.000Z");

        yield* world.runUntil(at("2027-04-26T10:40:00.000Z"));

        const owner = yield* world.userOf(ana);
        const notAdmitted = yield* onlyMeeting(owner, "2027-04-26");

        yield* microsoft.move(event.iCalUId, { startsAt: at("2027-04-26T12:00:00.000Z") });
        yield* world.runUntil(at("2027-04-26T12:05:00.000Z"));

        const meeting = yield* onlyMeeting(owner, "2027-04-26");

        assert.deepStrictEqual(
          notAdmitted.botSessions.map((session) => session.state),
          ["not_admitted"],
        );
        assert.deepStrictEqual(yield* startTimesOf(event), [
          "2027-04-26T09:59",
          "2027-04-26T11:59",
        ]);
        assert.deepStrictEqual(
          meeting.botSessions.map((session) => session.state),
          ["in_lobby", "not_admitted"],
        );
      }).pipe(Effect.provide(TestClock.layer())),
  );
});

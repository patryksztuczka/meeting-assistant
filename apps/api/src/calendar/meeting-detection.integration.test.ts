import { assert, layer } from "@effect/vitest";
import { MyBotPolicy } from "@meeting-assistant/domain/meetings/members";
import { FakeMicrosoft365 } from "@meeting-assistant/microsoft-graph/testing";
import { DateTime, Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";

import { ApiTestLayer, readToolResult, toolCall } from "../testing/api-harness.ts";
import { CalendarWorld } from "../testing/calendar-world.ts";

const ana = { name: "Ana Nowak", email: "ana@contoso.example" };

const ben = { name: "Ben Kowal", email: "ben@contoso.example" };

const cy = { name: "Cy Lis", email: "cy@contoso.example" };

const nina = { name: "Nina Brak", email: "nina@contoso.example" };

const xavier = { name: "Xavier Partner", email: "xavier@partner.example" };

const at = (iso: string) => DateTime.makeUnsafe(iso);

const clock = (time: DateTime.Utc) => DateTime.formatIso(time).slice(0, 16);

const WorldLayer = CalendarWorld.layer([ana, ben, cy, nina]).pipe(Layer.provideMerge(ApiTestLayer));

const startsOf = (link: Option.Option<string>) =>
  Effect.map(CalendarWorld, (world) => world.botStarts).pipe(
    Effect.flatten,
    Effect.map((starts) =>
      starts
        .filter((start) => Option.contains(link, start.link))
        .map((start) => [clock(start.at), start.notetakerName]),
    ),
  );

layer(WorldLayer, { excludeTestServices: true })(
  "Meeting detection, Owner and Bot Policy",
  (it) => {
    it.effect(
      "an internal Teams meeting with three Members gives one Notetaker, named after the Organizer",
      () =>
        Effect.gen(function* () {
          const world = yield* CalendarWorld;
          const microsoft = yield* FakeMicrosoft365;

          yield* world.begin(at("2027-01-04T06:00:00.000Z"));

          const event = yield* microsoft.createEvent({
            organizer: ana,
            attendees: [{ person: ben }, { person: cy }],
            subject: "Roadmap",
            startsAt: at("2027-01-04T10:00:00.000Z"),
            endsAt: at("2027-01-04T10:30:00.000Z"),
            meetingLink: "teams",
          });

          yield* world.runUntil(at("2027-01-04T10:05:00.000Z"));

          const owner = yield* world.userOf(ana);

          const meetings = yield* world.listMeetings(
            owner,
            at("2027-01-04T00:00:00.000Z"),
            at("2027-01-05T00:00:00.000Z"),
          );

          assert.deepStrictEqual(yield* startsOf(event.link), [
            ["2027-01-04T09:59", "Ana Nowak Notetaker"],
          ]);
          assert.deepStrictEqual(
            meetings.map((meeting) => [meeting.title, meeting.source]),
            [["Roadmap", "calendar"]],
          );
        }).pipe(Effect.provide(TestClock.layer())),
    );

    it.effect(
      "an external Google Meet invite to two Members gives one Notetaker, named after the first Member who accepted",
      () =>
        Effect.gen(function* () {
          const world = yield* CalendarWorld;
          const microsoft = yield* FakeMicrosoft365;

          yield* world.begin(at("2027-01-11T06:00:00.000Z"));

          const event = yield* microsoft.createEvent({
            organizer: xavier,
            attendees: [{ person: ben }, { person: cy }],
            subject: "Partner sync",
            startsAt: at("2027-01-11T10:00:00.000Z"),
            endsAt: at("2027-01-11T11:00:00.000Z"),
            meetingLink: "meet",
          });

          yield* world.runUntil(at("2027-01-11T06:20:00.000Z"));
          yield* microsoft.respond(event.iCalUId, cy, "accepted");
          yield* world.runUntil(at("2027-01-11T06:40:00.000Z"));
          yield* microsoft.respond(event.iCalUId, ben, "accepted");
          yield* world.runUntil(at("2027-01-11T10:05:00.000Z"));

          const owner = yield* world.userOf(cy);

          const [meeting] = yield* world.listMeetings(
            owner,
            at("2027-01-11T00:00:00.000Z"),
            at("2027-01-12T00:00:00.000Z"),
          );

          assert.deepStrictEqual(yield* startsOf(event.link), [
            ["2027-01-11T09:59", "Cy Lis Notetaker"],
          ]);
          assert.strictEqual(meeting?.platform, "meet");
        }).pipe(Effect.provide(TestClock.layer())),
    );

    it.effect("a Member with Bot Policy none who organizes a meeting gives no Notetaker", () =>
      Effect.gen(function* () {
        const world = yield* CalendarWorld;
        const microsoft = yield* FakeMicrosoft365;

        yield* world.begin(at("2027-01-18T06:00:00.000Z"));

        const organizer = yield* world.userOf(nina);

        const policy = yield* readToolResult(
          MyBotPolicy,
          yield* world.send(toolCall(organizer, "setMyBotPolicy", { botPolicy: "none" })),
        );

        const event = yield* microsoft.createEvent({
          organizer: nina,
          attendees: [{ person: ben, response: "accepted" }],
          subject: "One to one",
          startsAt: at("2027-01-18T10:00:00.000Z"),
          endsAt: at("2027-01-18T10:30:00.000Z"),
          meetingLink: "teams",
        });

        yield* world.runUntil(at("2027-01-18T10:30:00.000Z"));

        const meetings = yield* world.listMeetings(
          organizer,
          at("2027-01-18T00:00:00.000Z"),
          at("2027-01-19T00:00:00.000Z"),
        );

        assert.strictEqual(policy.botPolicy, "none");
        assert.deepStrictEqual(yield* startsOf(event.link), []);
        assert.deepStrictEqual(
          meetings.map((meeting) => [meeting.title, meeting.state]),
          [["One to one", null]],
        );
      }).pipe(Effect.provide(TestClock.layer())),
    );

    it.effect("a Calendar Event without a Meeting Link gives no Meeting", () =>
      Effect.gen(function* () {
        const world = yield* CalendarWorld;
        const microsoft = yield* FakeMicrosoft365;

        yield* world.begin(at("2027-01-25T06:00:00.000Z"));

        yield* microsoft.createEvent({
          organizer: ana,
          attendees: [{ person: ben }],
          subject: "Lunch",
          location: "Canteen, second floor",
          body: "See you there, menu at https://contoso.example/menu",
          startsAt: at("2027-01-25T12:00:00.000Z"),
          endsAt: at("2027-01-25T13:00:00.000Z"),
        });

        yield* world.runUntil(at("2027-01-25T12:30:00.000Z"));

        const meetings = yield* world.listMeetings(
          yield* world.userOf(ana),
          at("2027-01-25T00:00:00.000Z"),
          at("2027-01-26T00:00:00.000Z"),
        );

        const startsThatDay = (yield* world.botStarts).filter((start) =>
          clock(start.at).startsWith("2027-01-25"),
        );

        assert.deepStrictEqual(meetings, []);
        assert.deepStrictEqual(startsThatDay, []);
      }).pipe(Effect.provide(TestClock.layer())),
    );

    it.effect("each Occurrence of a daily Series gets its own Bot Session", () =>
      Effect.gen(function* () {
        const world = yield* CalendarWorld;
        const microsoft = yield* FakeMicrosoft365;

        yield* world.begin(at("2027-02-01T06:00:00.000Z"));

        const series = yield* microsoft.createEvent({
          organizer: ana,
          attendees: [{ person: ben }, { person: cy }],
          subject: "Daily",
          startsAt: at("2027-02-01T09:00:00.000Z"),
          endsAt: at("2027-02-01T09:15:00.000Z"),
          meetingLink: "teams",
          dailyOccurrences: 3,
        });

        yield* world.runUntil(at("2027-02-03T09:05:00.000Z"));

        const owner = yield* world.userOf(ana);

        const meetings = yield* world.listMeetings(
          owner,
          at("2027-02-01T00:00:00.000Z"),
          at("2027-02-04T00:00:00.000Z"),
        );

        const sessions = yield* Effect.forEach(meetings, (meeting) =>
          Effect.map(world.getMeeting(owner, meeting.id), ({ botSessions }) =>
            botSessions.map((session) => session.id),
          ),
        );

        const starts = (yield* world.botStarts).filter((start) =>
          Option.contains(series.link, start.link),
        );

        assert.deepStrictEqual(
          meetings.map((meeting) => clock(meeting.startsAt)),
          ["2027-02-01T09:00", "2027-02-02T09:00", "2027-02-03T09:00"],
        );
        assert.deepStrictEqual(
          sessions.map((ids) => ids.length),
          [1, 1, 1],
        );
        assert.strictEqual(new Set(sessions.flat()).size, 3);
        assert.deepStrictEqual(
          starts.map((start) => clock(start.at)),
          ["2027-02-01T08:59", "2027-02-02T08:59", "2027-02-03T08:59"],
        );
        assert.deepStrictEqual(
          starts.map((start) => start.botSessionId),
          sessions.flat(),
        );
      }).pipe(Effect.provide(TestClock.layer())),
    );

    it.effect("a private Calendar Event gives no Meeting", () =>
      Effect.gen(function* () {
        const world = yield* CalendarWorld;
        const microsoft = yield* FakeMicrosoft365;

        yield* world.begin(at("2027-02-08T06:00:00.000Z"));

        const event = yield* microsoft.createEvent({
          organizer: ana,
          attendees: [{ person: ben }],
          subject: "Salary review",
          isPrivate: true,
          startsAt: at("2027-02-08T10:00:00.000Z"),
          endsAt: at("2027-02-08T10:30:00.000Z"),
          meetingLink: "teams",
        });

        yield* world.runUntil(at("2027-02-08T10:05:00.000Z"));

        const meetings = yield* world.listMeetings(
          yield* world.userOf(ana),
          at("2027-02-08T00:00:00.000Z"),
          at("2027-02-09T00:00:00.000Z"),
        );

        assert.deepStrictEqual(meetings, []);
        assert.deepStrictEqual(yield* startsOf(event.link), []);
      }).pipe(Effect.provide(TestClock.layer())),
    );
  },
);

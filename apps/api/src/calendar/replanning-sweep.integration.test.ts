import { assert, layer } from "@effect/vitest";
import { FakeMicrosoft365 } from "@meeting-assistant/microsoft-graph/testing";
import { DateTime, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";

import { ApiTestLayer } from "../testing/api-harness.ts";
import { CalendarWorld } from "../testing/calendar-world.ts";

const ana = { name: "Ana Nowak", email: "ana@contoso.example" };

const ben = { name: "Ben Kowal", email: "ben@contoso.example" };

const at = (iso: string) => DateTime.makeUnsafe(iso);

const WorldLayer = CalendarWorld.layer([ana, ben]).pipe(Layer.provideMerge(ApiTestLayer));

layer(WorldLayer, { excludeTestServices: true })("The five-minute replanning sweep", (it) => {
  it.effect("leaves a Meeting already under way alone instead of replanning it every time", () =>
    Effect.gen(function* () {
      const world = yield* CalendarWorld;
      const microsoft = yield* FakeMicrosoft365;

      yield* world.begin(at("2027-05-03T06:00:00.000Z"));

      yield* microsoft.createEvent({
        organizer: ana,
        attendees: [{ person: ben, response: "accepted" }],
        subject: "Workshop",
        startsAt: at("2027-05-03T10:00:00.000Z"),
        endsAt: at("2027-05-03T12:00:00.000Z"),
        meetingLink: "teams",
      });

      yield* world.runUntil(at("2027-05-03T09:30:00.000Z"));

      const beforeTheStart = yield* world.sweep;

      yield* world.runUntil(at("2027-05-03T10:30:00.000Z"));

      const underWay = yield* world.sweep;

      assert.deepStrictEqual([beforeTheStart, underWay], [0, 0]);
    }).pipe(Effect.provide(TestClock.layer())),
  );
});

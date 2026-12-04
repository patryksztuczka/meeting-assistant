import { assert, describe, it } from "@effect/vitest";
import { CalendarSyncService } from "@meeting-assistant/core/calendar";
import type { ChangeNotice, LifecycleNotice } from "@meeting-assistant/core/calendar";
import { Effect, Layer, Option, Redacted } from "effect";
import { HttpRouter, HttpServer } from "effect/http";

import { GraphNotificationsHttpLayer } from "./graph-notifications.http.ts";

const ORIGIN = "https://notes.example.com";

const serve = (changes: Array<ChangeNotice>, lifecycle: Array<LifecycleNotice>) =>
  Effect.gen(function* () {
    const { handler, dispose } = HttpRouter.toWebHandler(
      GraphNotificationsHttpLayer.pipe(
        Layer.provide(
          Layer.mock(CalendarSyncService)({
            acceptNotifications: (notices) => Effect.sync(() => changes.push(...notices)),
            acceptLifecycle: (notices) => Effect.sync(() => lifecycle.push(...notices)),
          }),
        ),
        Layer.provide(HttpServer.layerServices),
      ),
      { disableLogger: true },
    );

    yield* Effect.addFinalizer(() => Effect.promise(dispose));

    return (request: Request) => Effect.promise(() => handler(request));
  });

const post = (path: string, body: string) =>
  new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });

const changeBatch = JSON.stringify({
  value: [
    {
      subscriptionId: "7f105c7d-2dc5-4530-97cd-4e7ae6534c07",
      clientState: "secret-state-of-ana",
      changeType: "updated",
      resource: "Users/00000000-0000-4000-8000-000000000001/Events/AAMkAGI2",
      resourceData: { "@odata.type": "#Microsoft.Graph.Event", id: "AAMkAGI2" },
    },
  ],
});

const lifecycleBatch = JSON.stringify({
  value: [
    {
      subscriptionId: "7f105c7d-2dc5-4530-97cd-4e7ae6534c07",
      clientState: "secret-state-of-ana",
      lifecycleEvent: "missed",
    },
  ],
});

describe("Graph notification routes", () => {
  it.effect("answers the validation handshake with the token as plain text", () =>
    Effect.gen(function* () {
      const send = yield* serve([], []);

      const responses = yield* Effect.forEach(
        ["/api/graph/notifications", "/api/graph/lifecycle"],
        (path) => send(post(`${path}?validationToken=Validation%3A%20Testing%20client`, "")),
      );

      for (const response of responses) {
        assert.strictEqual(response.status, 200);
        assert.include(response.headers.get("content-type") ?? "", "text/plain");
        assert.strictEqual(
          yield* Effect.promise(() => response.text()),
          "Validation: Testing client",
        );
      }
    }),
  );

  it.effect("accepts a batch of Change notifications with 202 and hands them to Calendar", () =>
    Effect.gen(function* () {
      const changes: Array<ChangeNotice> = [];
      const send = yield* serve(changes, []);

      const response = yield* send(post("/api/graph/notifications", changeBatch));

      assert.strictEqual(response.status, 202);
      assert.deepStrictEqual(
        changes.map((notice) => [
          notice.subscriptionId,
          Redacted.value(notice.clientState),
          Option.getOrNull(notice.eventId),
        ]),
        [["7f105c7d-2dc5-4530-97cd-4e7ae6534c07", "secret-state-of-ana", "AAMkAGI2"]],
      );
    }),
  );

  it.effect("accepts lifecycle notifications with 202 and hands them to Calendar", () =>
    Effect.gen(function* () {
      const lifecycle: Array<LifecycleNotice> = [];
      const send = yield* serve([], lifecycle);

      const response = yield* send(post("/api/graph/lifecycle", lifecycleBatch));

      assert.strictEqual(response.status, 202);
      assert.deepStrictEqual(
        lifecycle.map((notice) => notice.event),
        ["missed"],
      );
    }),
  );

  it.effect("refuses a body that is not a notification batch and passes nothing on", () =>
    Effect.gen(function* () {
      const changes: Array<ChangeNotice> = [];
      const send = yield* serve(changes, []);

      const response = yield* send(post("/api/graph/notifications", "not json"));

      assert.strictEqual(response.status, 400);
      assert.deepStrictEqual(changes, []);
    }),
  );
});

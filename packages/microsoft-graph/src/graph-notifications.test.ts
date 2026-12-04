import { assert, describe, it } from "@effect/vitest";
import type { ChangeNotice, LifecycleNotice } from "@meeting-assistant/core/calendar";
import { Effect, Option, Redacted } from "effect";
import { HttpServerResponse } from "effect/http";

import { mailbox } from "./graph-fixtures.ts";
import {
  decodeChangeNotifications,
  decodeLifecycleNotifications,
  validationResponse,
  validationTokenOf,
} from "./graph-notifications.ts";
import { tenantId } from "./scripted-http.ts";

const subscriptionId = "7f105c7d-2dc5-4530-97cd-4e7ae6534c07";

const eventId = "AAMkAGUwNjQ4ZjIxLTQ3Y2YtNDViMi1iZjc4LTMA=";

const changeNotification = (fields: Readonly<Record<string, string | null>> = {}) => ({
  id: "lsgTZMr9KwAAA",
  subscriptionId,
  subscriptionExpirationDateTime: "2026-12-10T22:11:09.952Z",
  clientState: "client-state-secret",
  changeType: "updated",
  resource: `Users/${mailbox}/Events/${eventId}`,
  tenantId,
  resourceData: {
    "@odata.type": "#Microsoft.Graph.Event",
    "@odata.id": `Users/${mailbox}/Events/${eventId}`,
    "@odata.etag": 'W/"DwAAABYAAAAiIsqMbYjsT5e/T7KzowPTAAAa/WKz"',
    id: eventId,
  },
  ...fields,
});

const plainChange = (notice: ChangeNotice) => ({
  subscriptionId: String(notice.subscriptionId),
  clientState: Redacted.value(notice.clientState),
  eventId: Option.map(notice.eventId, String),
});

const plainLifecycle = (notice: LifecycleNotice) => ({
  subscriptionId: String(notice.subscriptionId),
  clientState: Redacted.value(notice.clientState),
  event: notice.event,
});

describe("validationTokenOf", () => {
  it("reads the URL-decoded validation token Graph sends when it checks an endpoint", () => {
    assert.deepStrictEqual(
      validationTokenOf({
        url: "/api/graph/notifications?validationToken=Validation%3a+Testing+client+application+reachability",
      }),
      Option.some("Validation: Testing client application reachability"),
    );
  });

  it("has none for a notification", () => {
    assert.isTrue(Option.isNone(validationTokenOf({ url: "/api/graph/notifications" })));
  });

  it.effect("answers the token as text/plain", () =>
    Effect.gen(function* () {
      const response = validationResponse("Validation: token");

      const web = HttpServerResponse.toWeb(response);

      assert.strictEqual(web.status, 200);
      assert.strictEqual(web.headers.get("content-type"), "text/plain");
      assert.strictEqual(yield* Effect.promise(() => web.text()), "Validation: token");
    }),
  );
});

describe("decodeChangeNotifications", () => {
  it.effect("reads the subscription, clientState and event id of each change", () =>
    Effect.gen(function* () {
      const notices = yield* decodeChangeNotifications(
        JSON.stringify({
          value: [changeNotification(), changeNotification({ changeType: "deleted" })],
        }),
      );

      assert.deepStrictEqual(notices.map(plainChange), [
        { subscriptionId, clientState: "client-state-secret", eventId: Option.some(eventId) },
        { subscriptionId, clientState: "client-state-secret", eventId: Option.some(eventId) },
      ]);
    }),
  );

  it.effect("drops a notification without a clientState and keeps the rest of the batch", () =>
    Effect.gen(function* () {
      const notices = yield* decodeChangeNotifications(
        JSON.stringify({
          value: [
            changeNotification({ clientState: null }),
            changeNotification({ clientState: "" }),
            { resource: "no subscription" },
            changeNotification({ subscriptionId: "another-subscription" }),
          ],
        }),
      );

      assert.deepStrictEqual(
        notices.map(({ subscriptionId }) => String(subscriptionId)),
        ["another-subscription"],
      );
    }),
  );

  it.effect("keeps a notification without resource data, so the subscription is reconciled", () =>
    Effect.gen(function* () {
      const notices = yield* decodeChangeNotifications(
        JSON.stringify({ value: [changeNotification({ resourceData: null })] }),
      );

      assert.deepStrictEqual(
        notices.map(({ eventId }) => Option.isNone(eventId)),
        [true],
      );
    }),
  );

  it.effect("refuses a body that is not a notification collection", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(decodeChangeNotifications("<html>not json</html>"));

      assert.strictEqual(error._tag, "GraphNotificationError");
    }),
  );
});

describe("decodeLifecycleNotifications", () => {
  it.effect("reads each lifecycle event of a batch", () =>
    Effect.gen(function* () {
      const lifecycle = (lifecycleEvent: string) => ({
        subscriptionId,
        subscriptionExpirationDateTime: "2026-12-10T11:00:00.0000000Z",
        tenantId,
        clientState: "client-state-secret",
        lifecycleEvent,
      });

      const notices = yield* decodeLifecycleNotifications(
        JSON.stringify({
          value: [
            lifecycle("missed"),
            lifecycle("subscriptionRemoved"),
            lifecycle("reauthorizationRequired"),
            lifecycle("somethingNew"),
            { ...lifecycle("missed"), clientState: null },
          ],
        }),
      );

      assert.deepStrictEqual(notices.map(plainLifecycle), [
        { subscriptionId, clientState: "client-state-secret", event: "missed" },
        { subscriptionId, clientState: "client-state-secret", event: "subscription_removed" },
        { subscriptionId, clientState: "client-state-secret", event: "reauthorization_required" },
      ]);
    }),
  );
});

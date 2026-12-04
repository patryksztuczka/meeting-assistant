import { assert, describe, it } from "@effect/vitest";
import { CalendarSubscriptions, SubscriptionId } from "@meeting-assistant/core/calendar";
import { EntraObjectId } from "@meeting-assistant/core/organization";
import { DateTime, Duration, Effect, Layer, Option, Redacted } from "effect";
import { TestClock } from "effect/testing";

import { GraphCalendarSubscriptions } from "./graph-calendar-subscriptions.ts";
import { mailbox } from "./graph-fixtures.ts";
import { MicrosoftApp } from "./microsoft-app.ts";
import { appLayer, graphError, ok, scriptedHttp, settings } from "./scripted-http.ts";
import type { Answer } from "./scripted-http.ts";

const owner = EntraObjectId.make(mailbox);

const subscriptionId = SubscriptionId.make("7f105c7d-2dc5-4530-97cd-4e7ae6534c07");

const expiresAt = DateTime.makeUnsafe("2026-12-11T00:00:00Z");

const subscriptionReply = (expiration = "2026-12-11T00:00:00.0000000Z") =>
  ok({
    "@odata.context": "https://graph.microsoft.com/v1.0/$metadata#subscriptions/$entity",
    id: subscriptionId,
    resource: `users/${mailbox}/events`,
    applicationId: settings.clientId,
    changeType: "created,updated,deleted",
    clientState: null,
    notificationUrl: "https://hooks.example.com/api/graph/notifications",
    lifecycleNotificationUrl: "https://hooks.example.com/api/graph/lifecycle",
    expirationDateTime: expiration,
    creatorId: "8ee44408-0679-472c-bc2a-692812af3437",
    latestSupportedTlsVersion: "v1_2",
    notificationContentType: "application/json",
  });

const withSubscriptions = <A, E>(
  graph: ReadonlyArray<Answer>,
  body: Effect.Effect<A, E, CalendarSubscriptions>,
  app = appLayer,
) =>
  Effect.gen(function* () {
    const http = yield* scriptedHttp({ graph });

    const result = yield* body.pipe(
      Effect.provide(GraphCalendarSubscriptions.layer.pipe(Layer.provide([app, http.layer]))),
    );

    return { result, sent: yield* http.graphSent };
  });

const requests = (sent: ReadonlyArray<{ readonly method: string; readonly url: URL }>) =>
  sent.map(({ method, url }) => `${method} ${url.pathname}`);

describe("GraphCalendarSubscriptions.create", () => {
  it.effect("subscribes to a Member's events with lifecycle notifications and clientState", () =>
    Effect.gen(function* () {
      const { result, sent } = yield* withSubscriptions(
        [subscriptionReply()],
        CalendarSubscriptions.use((subscriptions) =>
          subscriptions.create(owner, Redacted.make("client-state-secret"), expiresAt),
        ),
      );

      assert.deepStrictEqual(result, { id: subscriptionId, expiresAt });
      assert.deepStrictEqual(requests(sent), ["POST /v1.0/subscriptions"]);
      assert.deepStrictEqual(JSON.parse(sent[0]?.body ?? ""), {
        changeType: "created,updated,deleted",
        notificationUrl: "https://hooks.example.com/api/graph/notifications",
        lifecycleNotificationUrl: "https://hooks.example.com/api/graph/lifecycle",
        resource: `users/${mailbox}/events`,
        expirationDateTime: "2026-12-11T00:00:00.000Z",
        clientState: "client-state-secret",
      });
    }),
  );

  it.effect("replaces a subscription a lost answer left behind", () =>
    Effect.gen(function* () {
      const { result, sent } = yield* withSubscriptions(
        [
          graphError(409, "ExtensionError"),
          ok({
            value: [
              { id: "old-one", resource: `Users/${mailbox}/Events` },
              { id: "someone-else", resource: "users/another/events" },
            ],
          }),
          { status: 204 },
          subscriptionReply(),
        ],
        CalendarSubscriptions.use((subscriptions) =>
          subscriptions.create(owner, Redacted.make("client-state-secret"), expiresAt),
        ),
      );

      assert.strictEqual(result.id, subscriptionId);
      assert.deepStrictEqual(requests(sent), [
        "POST /v1.0/subscriptions",
        "GET /v1.0/subscriptions",
        "DELETE /v1.0/subscriptions/old-one",
        "POST /v1.0/subscriptions",
      ]);
    }),
  );

  it.effect("refuses to subscribe without a public origin for notifications", () =>
    Effect.gen(function* () {
      const { result, sent } = yield* withSubscriptions(
        [],
        CalendarSubscriptions.use((subscriptions) =>
          Effect.all({
            enabled: Effect.succeed(subscriptions.enabled),
            error: Effect.flip(subscriptions.create(owner, Redacted.make("x"), expiresAt)),
          }),
        ),
        MicrosoftApp.layer({ ...settings, notificationOrigin: Option.none() }),
      );

      assert.isFalse(result.enabled);
      assert.strictEqual(result.error._tag, "CalendarSubscriptionError");
      assert.deepStrictEqual(sent, []);
    }),
  );
});

describe("GraphCalendarSubscriptions.renew", () => {
  it.effect("moves the expiry of a subscription", () =>
    Effect.gen(function* () {
      const { result, sent } = yield* withSubscriptions(
        [subscriptionReply("2026-12-14T00:00:00Z")],
        CalendarSubscriptions.use((subscriptions) =>
          subscriptions.renew(subscriptionId, DateTime.makeUnsafe("2026-12-14T00:00:00Z")),
        ),
      );

      assert.deepStrictEqual(result.expiresAt, DateTime.makeUnsafe("2026-12-14T00:00:00Z"));
      assert.deepStrictEqual(requests(sent), [`PATCH /v1.0/subscriptions/${subscriptionId}`]);
      assert.deepStrictEqual(JSON.parse(sent[0]?.body ?? ""), {
        expirationDateTime: "2026-12-14T00:00:00.000Z",
      });
    }),
  );

  it.effect("says a subscription Graph no longer has is gone", () =>
    Effect.gen(function* () {
      const { result } = yield* withSubscriptions(
        [graphError(404, "ResourceNotFound")],
        CalendarSubscriptions.use((subscriptions) =>
          Effect.flip(subscriptions.renew(subscriptionId, expiresAt)),
        ),
      );

      assert.strictEqual(result._tag, "SubscriptionGoneError");
    }),
  );

  it.effect("only reads a subscription reauthorized less than ten minutes ago", () =>
    Effect.gen(function* () {
      const { sent } = yield* withSubscriptions(
        [{ status: 200 }, subscriptionReply(), subscriptionReply()],
        Effect.gen(function* () {
          const subscriptions = yield* CalendarSubscriptions;
          yield* subscriptions.reauthorize(subscriptionId);
          yield* TestClock.adjust(Duration.minutes(9));
          yield* subscriptions.renew(subscriptionId, expiresAt);
          yield* TestClock.adjust(Duration.minutes(1));
          yield* subscriptions.renew(subscriptionId, expiresAt);
        }),
      );

      assert.deepStrictEqual(requests(sent), [
        `POST /v1.0/subscriptions/${subscriptionId}/reauthorize`,
        `GET /v1.0/subscriptions/${subscriptionId}`,
        `PATCH /v1.0/subscriptions/${subscriptionId}`,
      ]);
    }),
  );
});

describe("GraphCalendarSubscriptions.reauthorize", () => {
  it.effect(
    "skips a subscription renewed less than ten minutes ago, since renewing reauthorizes it",
    () =>
      Effect.gen(function* () {
        const { sent } = yield* withSubscriptions(
          [subscriptionReply(), { status: 200 }],
          Effect.gen(function* () {
            const subscriptions = yield* CalendarSubscriptions;
            yield* subscriptions.renew(subscriptionId, expiresAt);
            yield* subscriptions.reauthorize(subscriptionId);
            yield* TestClock.adjust(Duration.minutes(10));
            yield* subscriptions.reauthorize(subscriptionId);
          }),
        );

        assert.deepStrictEqual(requests(sent), [
          `PATCH /v1.0/subscriptions/${subscriptionId}`,
          `POST /v1.0/subscriptions/${subscriptionId}/reauthorize`,
        ]);
      }),
  );

  it.effect("says a subscription Graph no longer has is gone", () =>
    Effect.gen(function* () {
      const { result } = yield* withSubscriptions(
        [graphError(404, "ResourceNotFound")],
        CalendarSubscriptions.use((subscriptions) =>
          Effect.flip(subscriptions.reauthorize(subscriptionId)),
        ),
      );

      assert.strictEqual(result._tag, "SubscriptionGoneError");
    }),
  );
});

describe("GraphCalendarSubscriptions.remove", () => {
  it.effect("deletes a subscription and treats one already gone as removed", () =>
    Effect.gen(function* () {
      const { sent } = yield* withSubscriptions(
        [{ status: 204 }, graphError(404, "ResourceNotFound")],
        Effect.gen(function* () {
          const subscriptions = yield* CalendarSubscriptions;
          yield* subscriptions.remove(subscriptionId);
          yield* subscriptions.remove(subscriptionId);
        }),
      );

      assert.deepStrictEqual(requests(sent), [
        `DELETE /v1.0/subscriptions/${subscriptionId}`,
        `DELETE /v1.0/subscriptions/${subscriptionId}`,
      ]);
    }),
  );
});

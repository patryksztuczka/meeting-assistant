import { assert, describe, it } from "@effect/vitest";
import { ConnectionService } from "@meeting-assistant/core/organization";
import type { AdminConsentCallback, ConnectionOutcome } from "@meeting-assistant/core/organization";
import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServer } from "effect/http";

import { AdminConsentHttpLayer } from "./admin-consent.http.ts";

const ORIGIN = "https://notes.example.com";

const serve = (outcome: ConnectionOutcome, callbacks: Array<AdminConsentCallback>) =>
  Effect.gen(function* () {
    const { handler, dispose } = HttpRouter.toWebHandler(
      AdminConsentHttpLayer.pipe(
        Layer.provide(
          Layer.mock(ConnectionService)({
            completeConnection: (callback) =>
              Effect.sync(() => callbacks.push(callback)).pipe(Effect.as(outcome)),
          }),
        ),
        Layer.provide(HttpServer.layerServices),
      ),
      { disableLogger: true },
    );

    yield* Effect.addFinalizer(() => Effect.promise(dispose));

    return (path: string) => Effect.promise(() => handler(new Request(`${ORIGIN}${path}`)));
  });

describe("Admin Consent callback", () => {
  it.effect("completes the Connection and sends the browser to the result page", () =>
    Effect.gen(function* () {
      const callbacks: Array<AdminConsentCallback> = [];
      const open = yield* serve("connected", callbacks);

      const response = yield* open(
        "/api/organization/admin-consent?admin_consent=True&tenant=7c1d2e3f&state=s7a1e",
      );

      assert.strictEqual(response.status, 303);
      assert.strictEqual(response.headers.get("location"), "/admin-consent?result=connected");
      assert.deepStrictEqual(
        callbacks.map(({ state, tenant, error }) => [
          Option.getOrNull(state),
          Option.getOrNull(tenant),
          Option.getOrNull(error),
        ]),
        [["s7a1e", "7c1d2e3f", null]],
      );
    }),
  );

  it.effect("passes Microsoft's refusal on and shows what the service decided", () =>
    Effect.gen(function* () {
      const callbacks: Array<AdminConsentCallback> = [];
      const open = yield* serve("refused", callbacks);

      const response = yield* open(
        "/api/organization/admin-consent?error=access_denied&error_description=The+admin+canceled&state=s7a1e",
      );

      assert.strictEqual(response.headers.get("location"), "/admin-consent?result=refused");
      assert.deepStrictEqual(
        callbacks.map(({ error }) => Option.getOrNull(error)),
        ["access_denied"],
      );
    }),
  );
});

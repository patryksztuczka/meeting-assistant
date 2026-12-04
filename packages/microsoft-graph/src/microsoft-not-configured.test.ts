import { assert, describe, it } from "@effect/vitest";
import { CalendarSubscriptions } from "@meeting-assistant/core/calendar";
import { MicrosoftTenant } from "@meeting-assistant/core/organization";
import { Effect, Option } from "effect";

import { MicrosoftNotConfigured } from "./microsoft-not-configured.ts";

describe("Microsoft 365 when it is not configured", () => {
  it.effect(
    "subscribes to nothing, refuses the Connection and links to the page that says why",
    () =>
      Effect.gen(function* () {
        const tenant = yield* MicrosoftTenant;
        const subscriptions = yield* CalendarSubscriptions;

        const verified = yield* Effect.flip(tenant.verifyConnection);

        assert.isFalse(subscriptions.enabled);
        assert.strictEqual(verified._tag, "MicrosoftUnavailableError");
        assert.strictEqual(
          tenant.adminConsentUrl("s7a1e"),
          "http://localhost:5173/admin-consent?result=not_configured",
        );
      }).pipe(
        Effect.provide(MicrosoftNotConfigured.layer(Option.some(new URL("http://localhost:5173")))),
      ),
  );
});

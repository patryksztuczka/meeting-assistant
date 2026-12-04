import { assert, describe, it } from "@effect/vitest";
import { MicrosoftTenant } from "@meeting-assistant/core/organization";
import type {
  ConnectionNotGrantedError,
  MicrosoftUnavailableError,
} from "@meeting-assistant/core/organization";
import { Duration, Effect, Fiber, Layer, Predicate } from "effect";
import { TestClock } from "effect/testing";

import { GraphMicrosoftTenant } from "./graph-microsoft-tenant.ts";
import {
  appLayer,
  fakeJwt,
  grantedRoles,
  scriptedHttp,
  settings,
  tenantId,
  tokenReply,
} from "./scripted-http.ts";
import type { Answer } from "./scripted-http.ts";

const withTenant = <A, E>(
  token: ReadonlyArray<Answer>,
  body: Effect.Effect<A, E, MicrosoftTenant>,
) =>
  Effect.gen(function* () {
    const http = yield* scriptedHttp({ token });

    const fiber = yield* Effect.forkChild(
      body.pipe(
        Effect.provide(GraphMicrosoftTenant.layer.pipe(Layer.provide([appLayer, http.layer]))),
      ),
    );

    yield* TestClock.adjust(Duration.minutes(1));

    return { result: yield* Fiber.join(fiber), tokenSent: yield* http.tokenSent };
  });

const withRoles = (roles: ReadonlyArray<string>, tid = tenantId) =>
  tokenReply(fakeJwt({ tid, roles }));

const missingRolesOf = (error: ConnectionNotGrantedError | MicrosoftUnavailableError) =>
  Predicate.isTagged(error, "ConnectionNotGrantedError") ? error.missingRoles : error._tag;

describe("GraphMicrosoftTenant.adminConsentUrl", () => {
  it.effect("asks the configured tenant for consent to every app permission", () =>
    Effect.gen(function* () {
      const { result } = yield* withTenant(
        [],
        MicrosoftTenant.use((tenant) => Effect.succeed(tenant.adminConsentUrl("opaque-state"))),
      );

      const url = new URL(result);
      assert.strictEqual(url.origin, "https://login.microsoftonline.com");
      assert.strictEqual(url.pathname, `/${tenantId}/v2.0/adminconsent`);
      assert.deepStrictEqual(Object.fromEntries(url.searchParams), {
        client_id: settings.clientId,
        scope: "https://graph.microsoft.com/.default",
        redirect_uri: "https://notes.example.com/api/organization/admin-consent",
        state: "opaque-state",
      });
    }),
  );
});

describe("GraphMicrosoftTenant.verifyConnection", () => {
  it.effect("accepts a token from the configured tenant that carries both roles", () =>
    Effect.gen(function* () {
      const { tokenSent } = yield* withTenant(
        [withRoles(grantedRoles)],
        MicrosoftTenant.use((tenant) => tenant.verifyConnection),
      );

      assert.strictEqual(tokenSent.length, 1);
    }),
  );

  it.effect("asks again while the roles have not reached the token yet", () =>
    Effect.gen(function* () {
      const { tokenSent } = yield* withTenant(
        [withRoles([]), withRoles(["Calendars.Read"]), withRoles(grantedRoles)],
        MicrosoftTenant.use((tenant) => tenant.verifyConnection),
      );

      assert.strictEqual(tokenSent.length, 3);
    }),
  );

  it.effect("names the roles still missing after thirty seconds", () =>
    Effect.gen(function* () {
      const { result, tokenSent } = yield* withTenant(
        Array(7).fill(withRoles(["User.Read.All"])),
        MicrosoftTenant.use((tenant) => Effect.flip(tenant.verifyConnection)),
      );

      assert.deepStrictEqual(missingRolesOf(result), ["Calendars.Read"]);
      assert.strictEqual(tokenSent.length, 7);
    }),
  );

  it.effect("trusts the token's tenant, not anything the consent callback said", () =>
    Effect.gen(function* () {
      const { result } = yield* withTenant(
        Array(7).fill(withRoles(grantedRoles, "00000000-0000-0000-0000-000000000000")),
        MicrosoftTenant.use((tenant) => Effect.flip(tenant.verifyConnection)),
      );

      assert.deepStrictEqual(missingRolesOf(result), grantedRoles);
    }),
  );

  it.effect("reports Microsoft as unavailable when no token can be had", () =>
    Effect.gen(function* () {
      const { result } = yield* withTenant(
        [{ status: 400, json: { error: "unauthorized_client" } }],
        MicrosoftTenant.use((tenant) => Effect.flip(tenant.verifyConnection)),
      );

      assert.strictEqual(result._tag, "MicrosoftUnavailableError");
    }),
  );
});

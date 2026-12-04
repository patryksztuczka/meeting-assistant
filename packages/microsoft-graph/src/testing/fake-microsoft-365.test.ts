import { assert, describe, it } from "@effect/vitest";
import { Directory, EntraObjectId, MicrosoftTenant } from "@meeting-assistant/core/organization";
import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";

import { FakeMicrosoft365 } from "./fake-microsoft-365.ts";

const tenantId = "9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f";

const redirectUri = "https://notes.example.com/api/organization/admin-consent";

const inTenant = Effect.provide(
  FakeMicrosoft365.layer({ tenantId, clientId: "app-1", redirectUri }),
);

const at = (time: string) => DateTime.makeUnsafe(`2026-12-04T${time}:00Z`);

const setNow = (time: string) => TestClock.setTime(DateTime.toEpochMillis(at(time)));

describe("FakeMicrosoft365 directory", () => {
  it.effect("lists every person with their kind, state and lowercased addresses", () =>
    Effect.gen(function* () {
      const m365 = yield* FakeMicrosoft365;
      const directory = yield* Directory;

      yield* m365.grantConsent();

      const ana = yield* m365.addPerson({
        name: "Ana Nowak",
        email: "Ana@Contoso.com",
        aliases: ["ana.nowak@contoso.com"],
      });

      const guest = yield* m365.addPerson({
        name: "Gil Guest",
        email: "gil@partner.com",
        kind: "guest",
      });

      const leaver = yield* m365.addPerson({
        name: "Lea Left",
        email: "lea@contoso.com",
        enabled: false,
      });

      const people = yield* directory.listPeople;

      assert.deepStrictEqual(people, [
        {
          objectId: ana.objectId,
          name: "Ana Nowak",
          email: "Ana@Contoso.com",
          addresses: ["ana@contoso.com", "ana.nowak@contoso.com"],
          kind: "member",
          enabled: true,
        },
        {
          objectId: guest.objectId,
          name: "Gil Guest",
          email: "gil@partner.com",
          addresses: ["gil@partner.com"],
          kind: "guest",
          enabled: true,
        },
        {
          objectId: leaver.objectId,
          name: "Lea Left",
          email: "lea@contoso.com",
          addresses: ["lea@contoso.com"],
          kind: "member",
          enabled: false,
        },
      ]);
    }).pipe(inTenant),
  );

  it.effect("keeps a given object id and follows updates and removals", () =>
    Effect.gen(function* () {
      const m365 = yield* FakeMicrosoft365;
      const directory = yield* Directory;
      const objectId = EntraObjectId.make("3b9d6a4e-2c1f-4e8a-9b7d-5f0e1a2b3c4d");

      yield* m365.grantConsent();
      yield* m365.addPerson({ objectId, name: "Ben", email: "ben@contoso.com" });
      const cat = yield* m365.addPerson({ name: "Cat", email: "cat@contoso.com" });
      yield* m365.updatePerson(objectId, { name: "Ben Brown", enabled: false });
      yield* m365.removePerson(cat.objectId);

      const people = yield* directory.listPeople;

      assert.deepStrictEqual(
        people.map(({ objectId: id, name, enabled }) => ({ id, name, enabled })),
        [{ id: objectId, name: "Ben Brown", enabled: false }],
      );
    }).pipe(inTenant),
  );

  it.effect("cannot be read before Admin Consent grants User.Read.All", () =>
    Effect.gen(function* () {
      const m365 = yield* FakeMicrosoft365;
      const directory = yield* Directory;

      const before = yield* Effect.flip(directory.listPeople);
      yield* m365.grantConsent({ roles: ["Calendars.Read"] });
      const withoutRole = yield* Effect.flip(directory.listPeople);
      yield* m365.grantConsent();
      const after = yield* directory.listPeople;

      assert.strictEqual(before._tag, "DirectoryUnavailableError");
      assert.strictEqual(withoutRole._tag, "DirectoryUnavailableError");
      assert.deepStrictEqual(after, []);
    }).pipe(inTenant),
  );

  it.effect("fails the next reads it is told to fail, then recovers", () =>
    Effect.gen(function* () {
      const m365 = yield* FakeMicrosoft365;
      const directory = yield* Directory;

      yield* m365.grantConsent();
      yield* m365.failNext({ service: "directory" }, 2);

      const first = yield* Effect.flip(directory.listPeople);
      const second = yield* Effect.flip(directory.listPeople);
      const third = yield* directory.listPeople;

      assert.strictEqual(first._tag, "DirectoryUnavailableError");
      assert.strictEqual(second._tag, "DirectoryUnavailableError");
      assert.deepStrictEqual(third, []);
    }).pipe(inTenant),
  );
});

const missingRoles = MicrosoftTenant.use((tenant) => tenant.verifyConnection).pipe(
  Effect.catchTag("MicrosoftUnavailableError", Effect.die),
  Effect.flip,
  Effect.map((error) => error.missingRoles),
);

describe("FakeMicrosoft365 tenant", () => {
  it.effect("builds the Admin Consent URL for the configured tenant", () =>
    Effect.gen(function* () {
      const tenant = yield* MicrosoftTenant;

      const url = new URL(tenant.adminConsentUrl("state-1"));

      assert.strictEqual(
        `${url.origin}${url.pathname}`,
        `https://login.microsoftonline.com/${tenantId}/v2.0/adminconsent`,
      );
      assert.deepStrictEqual(Object.fromEntries(url.searchParams), {
        client_id: "app-1",
        scope: "https://graph.microsoft.com/.default",
        redirect_uri: redirectUri,
        state: "state-1",
      });
    }).pipe(inTenant),
  );

  it.effect("redirects an approved consent back with the state and grants the roles", () =>
    Effect.gen(function* () {
      const m365 = yield* FakeMicrosoft365;
      const tenant = yield* MicrosoftTenant;

      const before = yield* Effect.flip(tenant.verifyConnection);

      const redirect = new URL(
        yield* m365.answerAdminConsent(tenant.adminConsentUrl("state-2"), "approve"),
      );

      yield* tenant.verifyConnection;

      assert.strictEqual(before._tag, "ConnectionNotGrantedError");
      assert.strictEqual(`${redirect.origin}${redirect.pathname}`, redirectUri);
      assert.deepStrictEqual(Object.fromEntries(redirect.searchParams), {
        admin_consent: "True",
        tenant: tenantId,
        state: "state-2",
      });
    }).pipe(inTenant),
  );

  it.effect("redirects a refused consent back with an error and grants nothing", () =>
    Effect.gen(function* () {
      const m365 = yield* FakeMicrosoft365;
      const tenant = yield* MicrosoftTenant;

      const redirect = new URL(
        yield* m365.answerAdminConsent(tenant.adminConsentUrl("state-3"), "refuse"),
      );

      const error = yield* Effect.flip(tenant.verifyConnection);

      assert.strictEqual(redirect.searchParams.get("error"), "access_denied");
      assert.strictEqual(redirect.searchParams.get("state"), "state-3");
      assert.isFalse(redirect.searchParams.has("admin_consent"));
      assert.strictEqual(error._tag, "ConnectionNotGrantedError");
    }).pipe(inTenant),
  );

  it.effect("reports the roles missing until they show up in the token", () =>
    Effect.gen(function* () {
      const m365 = yield* FakeMicrosoft365;
      const tenant = yield* MicrosoftTenant;

      yield* setNow("10:00");
      yield* m365.grantConsent({ roles: ["Calendars.Read"] });
      const partial = yield* missingRoles;
      yield* m365.grantConsent({ visibleAfter: "20 seconds" });
      const lagging = yield* missingRoles;
      yield* TestClock.adjust("20 seconds");
      yield* tenant.verifyConnection;

      assert.deepStrictEqual(partial, ["User.Read.All"]);
      assert.deepStrictEqual(lagging, ["Calendars.Read", "User.Read.All"]);
    }).pipe(inTenant),
  );

  it.effect("fails verification with Microsoft unavailable when told to", () =>
    Effect.gen(function* () {
      const m365 = yield* FakeMicrosoft365;
      const tenant = yield* MicrosoftTenant;

      yield* m365.grantConsent();
      yield* m365.failNext({ service: "tenant" });
      const error = yield* Effect.flip(tenant.verifyConnection);
      yield* tenant.verifyConnection;

      assert.strictEqual(error._tag, "MicrosoftUnavailableError");
    }).pipe(inTenant),
  );
});

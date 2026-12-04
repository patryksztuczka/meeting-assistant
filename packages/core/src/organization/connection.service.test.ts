// @effect-diagnostics unstableApiUsage:off -- the Connection's single-use state needs secure random bytes and SHA-256 from Crypto (defaults.random), and tsconfig.base.json does not list effect/Crypto in allowedUnstableApis yet.
import { assert, describe, it } from "@effect/vitest";
import { User, UserId } from "@meeting-assistant/domain/identity/user";
import { Crypto, DateTime, Deferred, Effect, Fiber, Layer, Option, Ref } from "effect";
import { TestClock } from "effect/testing";

import { ConnectionService } from "./connection.service.ts";
import { MicrosoftTenant } from "./microsoft-tenant.ts";
import type { MicrosoftTenantApi } from "./microsoft-tenant.ts";
import { OrganizationJobs } from "./organization-jobs.ts";
import type { OrganizationJobsApi } from "./organization-jobs.ts";
import {
  ConnectionNotGrantedError,
  MicrosoftUnavailableError,
  OrganizationJobPublishError,
} from "./organization.errors.ts";
import { OrganizationStore } from "./organization.store.ts";
import type {
  ConsentRequest,
  OrganizationStoreApi,
  StoredConnection,
  StoredOrganization,
} from "./organization.store.ts";
import type { AdminConsentCallback, MemberRecord } from "./organization.ts";

const STATE = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc";

const STATE_HASH = "dc4bf80c77473d130fa0de86ba4018fe98bb214005e6a5891d12ba91446f9e81";

const now = DateTime.makeUnsafe("2026-12-04T10:00:00.000Z");

const ana = new User({ id: UserId.make("user-ana"), name: "Ana Smith", email: "ana@contoso.com" });

const ben = new User({ id: UserId.make("user-ben"), name: "Ben Jones", email: "ben@contoso.com" });

const memberOf = (user: User, isAdmin: boolean): MemberRecord => ({
  userId: user.id,
  objectId: Option.none(),
  name: user.name,
  email: user.email,
  addresses: [user.email],
  isAdmin,
});

const organization = (connection: Option.Option<StoredConnection>): StoredOrganization => ({
  version: 0,
  policy: Option.none(),
  connection,
  members: [memberOf(ana, true), memberOf(ben, false)],
  directorySyncedAt: Option.none(),
});

const SevensCrypto = Layer.succeed(
  Crypto.Crypto,
  Crypto.make({
    randomBytes: (size) => new Uint8Array(size).fill(7),
    digest: (algorithm, data) =>
      Effect.promise(() => crypto.subtle.digest(algorithm, new Uint8Array(data))).pipe(
        Effect.map((digest) => new Uint8Array(digest)),
      ),
  }),
);

const tenantGranting: MicrosoftTenantApi = {
  adminConsentUrl: (state) =>
    `https://login.microsoftonline.com/contoso/v2.0/adminconsent?state=${state}`,
  verifyConnection: Effect.void,
};

interface World {
  readonly consentRequests: Ref.Ref<ReadonlyArray<ConsentRequest>>;
  readonly connections: Ref.Ref<ReadonlyArray<StoredConnection>>;
  readonly syncRequests: Ref.Ref<number>;
}

const withConnection = <A, E>(
  options: {
    readonly connection?: Option.Option<StoredConnection>;
    readonly requestedBy?: Option.Option<UserId>;
    readonly tenant?: Partial<MicrosoftTenantApi>;
    readonly jobs?: Partial<OrganizationJobsApi>;
  },
  test: (connection: ConnectionService["Service"], world: World) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(now));

    const world: World = {
      consentRequests: yield* Ref.make<ReadonlyArray<ConsentRequest>>([]),
      connections: yield* Ref.make<ReadonlyArray<StoredConnection>>([]),
      syncRequests: yield* Ref.make(0),
    };

    const store: Partial<OrganizationStoreApi> = {
      load: Effect.succeed(organization(options.connection ?? Option.none())),
      createConsentRequest: (request) =>
        Ref.update(world.consentRequests, (all) => [...all, request]),
      consumeConsentRequest: (stateHash) =>
        Effect.succeed(
          stateHash === STATE_HASH ? (options.requestedBy ?? Option.some(ana.id)) : Option.none(),
        ),
      saveConnection: (connection) => Ref.update(world.connections, (all) => [...all, connection]),
    };

    const layer = ConnectionService.layer({ bootstrapAdminEmail: Option.none() }).pipe(
      Layer.provide([
        Layer.mock(OrganizationStore, store),
        Layer.succeed(MicrosoftTenant, { ...tenantGranting, ...options.tenant }),
        Layer.mock(OrganizationJobs, {
          requestDirectorySync: Ref.update(world.syncRequests, (n) => n + 1),
          ...options.jobs,
        }),
        SevensCrypto,
      ]),
    );

    return yield* ConnectionService.pipe(
      Effect.flatMap((connection) => test(connection, world)),
      Effect.provide(layer),
    );
  });

const callback = (overrides: Partial<AdminConsentCallback> = {}): AdminConsentCallback => ({
  state: Option.some(STATE),
  tenant: Option.some("contoso-tenant-id"),
  error: Option.none(),
  ...overrides,
});

describe("ConnectionService.startConnection", () => {
  it.effect("gives an Admin a consent link that works once, for one hour", () =>
    withConnection({}, (connection, world) =>
      Effect.gen(function* () {
        const link = yield* connection.startConnection(ana);

        assert.strictEqual(
          link.consentUrl,
          `https://login.microsoftonline.com/contoso/v2.0/adminconsent?state=${STATE}`,
        );
        assert.strictEqual(DateTime.formatIso(link.expiresAt), "2026-12-04T11:00:00.000Z");
        assert.isNull(link.connectedSince);
        assert.deepStrictEqual(
          (yield* Ref.get(world.consentRequests)).map((request) => ({
            stateHash: request.stateHash,
            requestedBy: request.requestedBy,
            createdAt: DateTime.formatIso(request.createdAt),
            expiresAt: DateTime.formatIso(request.expiresAt),
          })),
          [
            {
              stateHash: STATE_HASH,
              requestedBy: ana.id,
              createdAt: "2026-12-04T10:00:00.000Z",
              expiresAt: "2026-12-04T11:00:00.000Z",
            },
          ],
        );
      }),
    ),
  );

  it.effect("says since when the Organization has been connected", () =>
    withConnection(
      {
        connection: Option.some({
          connectedAt: DateTime.makeUnsafe("2026-12-01T09:00:00.000Z"),
          connectedBy: Option.some(ana.id),
        }),
      },
      (connection) =>
        Effect.gen(function* () {
          const link = yield* connection.startConnection(ana);

          assert.strictEqual(
            link.connectedSince === null ? null : DateTime.formatIso(link.connectedSince),
            "2026-12-01T09:00:00.000Z",
          );
        }),
    ),
  );

  it.effect("refuses a Member who is not an Admin", () =>
    withConnection({}, (connection, world) =>
      Effect.gen(function* () {
        const error = yield* connection.startConnection(ben).pipe(Effect.flip);

        assert.strictEqual(
          error.message,
          "Only an Admin can connect Microsoft 365. Ask an Admin of your Organization.",
        );
        assert.deepStrictEqual(yield* Ref.get(world.consentRequests), []);
      }),
    ),
  );
});

describe("ConnectionService.completeConnection", () => {
  it.effect("stores the Connection for the Admin who asked and requests a Directory sync", () =>
    withConnection({}, (connection, world) =>
      Effect.gen(function* () {
        assert.strictEqual(yield* connection.completeConnection(callback()), "connected");
        assert.deepStrictEqual(
          (yield* Ref.get(world.connections)).map((saved) => [
            DateTime.formatIso(saved.connectedAt),
            saved.connectedBy,
          ]),
          [["2026-12-04T10:00:00.000Z", Option.some(ana.id)]],
        );
        assert.strictEqual(yield* Ref.get(world.syncRequests), 1);
      }),
    ),
  );

  it.effect(
    "connects whatever tenant the callback names, because only the configured one is checked",
    () =>
      withConnection({}, (connection) =>
        Effect.gen(function* () {
          assert.strictEqual(
            yield* connection.completeConnection(
              callback({ tenant: Option.some("another-tenant") }),
            ),
            "connected",
          );
        }),
      ),
  );

  it.effect(
    "is invalid without a state or with a state it did not issue, or one already used",
    () =>
      withConnection({ requestedBy: Option.none() }, (connection, world) =>
        Effect.gen(function* () {
          assert.strictEqual(
            yield* connection.completeConnection(callback({ state: Option.none() })),
            "invalid",
          );
          assert.strictEqual(
            yield* connection.completeConnection(callback({ state: Option.some("forged") })),
            "invalid",
          );
          assert.strictEqual(yield* connection.completeConnection(callback()), "invalid");
          assert.deepStrictEqual(yield* Ref.get(world.connections), []);
        }),
      ),
  );

  it.effect("is refused when Microsoft reports an error", () =>
    withConnection({}, (connection, world) =>
      Effect.gen(function* () {
        assert.strictEqual(
          yield* connection.completeConnection(callback({ error: Option.some("access_denied") })),
          "refused",
        );
        assert.deepStrictEqual(yield* Ref.get(world.connections), []);
      }),
    ),
  );

  it.effect("is not granted when the token lacks a role", () =>
    withConnection(
      {
        tenant: {
          verifyConnection: Effect.fail(
            new ConnectionNotGrantedError({ missingRoles: ["User.Read.All"] }),
          ),
        },
      },
      (connection, world) =>
        Effect.gen(function* () {
          assert.strictEqual(yield* connection.completeConnection(callback()), "not_granted");
          assert.deepStrictEqual(yield* Ref.get(world.connections), []);
          assert.strictEqual(yield* Ref.get(world.syncRequests), 0);
        }),
    ),
  );

  it.effect("is not granted when Microsoft cannot be reached to verify it", () =>
    withConnection(
      {
        tenant: { verifyConnection: Effect.fail(new MicrosoftUnavailableError({ cause: "503" })) },
      },
      (connection, world) =>
        Effect.gen(function* () {
          assert.strictEqual(yield* connection.completeConnection(callback()), "not_granted");
          assert.deepStrictEqual(yield* Ref.get(world.connections), []);
        }),
    ),
  );

  it.effect("still connects when the Directory sync cannot be requested", () =>
    Effect.flatMap(Deferred.make<void>(), (attempted) =>
      withConnection(
        {
          jobs: {
            requestDirectorySync: Effect.andThen(
              Deferred.succeed(attempted, undefined),
              Effect.fail(new OrganizationJobPublishError({ cause: "down" })),
            ),
          },
        },
        (connection, world) =>
          Effect.gen(function* () {
            const outcome = yield* Effect.forkChild(connection.completeConnection(callback()));

            yield* Deferred.await(attempted);
            yield* TestClock.adjust("1 second");

            assert.strictEqual(yield* Fiber.join(outcome), "connected");
            assert.strictEqual((yield* Ref.get(world.connections)).length, 1);
          }),
      ),
    ),
  );
});

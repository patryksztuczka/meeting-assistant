import { assert, describe, layer } from "@effect/vitest";
import { EntraObjectId, OrganizationStore } from "@meeting-assistant/core/organization";
import type { DirectoryMember } from "@meeting-assistant/core/organization";
import { User, UserId } from "@meeting-assistant/domain/identity/user";
import { OrganizationPolicy } from "@meeting-assistant/domain/organization/organization";
import { Array as Arr, DateTime, Effect, Layer, Option } from "effect";
import { SqlClient } from "effect/sql";

import { OrganizationRepositoryLayer } from "./organization.repository.ts";
import { PgTestLayer } from "./testing/pg-test.ts";

const CONCURRENT_CALLS = 8;

const at = (iso: string) => DateTime.makeUnsafe(iso);

const userId = (n: number) => UserId.make(`user-${n}`);

const objectId = (n: number) =>
  EntraObjectId.make(`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);

const user = (n: number) =>
  new User({ id: userId(n), name: `Person ${n}`, email: `Person${n}@Contoso.com` });

const listed = (n: number, overrides: Partial<DirectoryMember> = {}): DirectoryMember => ({
  userId: userId(n),
  objectId: objectId(n),
  name: `Person ${n}`,
  email: `person${n}@contoso.com`,
  addresses: [`person${n}@contoso.com`, `p${n}@contoso.com`],
  ...overrides,
});

const policy = new OrganizationPolicy({
  defaultBotPolicy: "organized_by_me",
  notetakerNameTemplate: "Notes for {Owner}",
  lobbyTimeoutMinutes: 15,
  aloneLimitMinutes: 3,
  recordLimitMinutes: 120,
  retentionDays: 90,
});

const seedUsers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* Effect.forEach(
    Arr.range(1, 9),
    (n) => sql`
      insert into "users" ("id", "name", "email", "emailVerified")
      values (${userId(n)}, ${`Person ${n}`}, ${`person${n}@contoso.com`}, true)
    `,
    { discard: true },
  );
});

const resetOrganization = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`delete from "members"`;
  yield* sql`delete from "admin_consent_requests"`;
  yield* sql`
    update "organizations" set "connectedAt" = null, "connectedBy" = null, "policy" = null,
      "version" = 0, "directorySyncedAt" = null
  `;
});

const OrganizationStoreOnPostgres = OrganizationRepositoryLayer.pipe(
  Layer.provideMerge(Layer.effectDiscard(seedUsers).pipe(Layer.provideMerge(PgTestLayer))),
);

const memberIds = (members: ReadonlyArray<{ readonly userId: UserId }>) =>
  members.map((member) => member.userId);

describe("OrganizationStore on Postgres", () => {
  layer(OrganizationStoreOnPostgres, { excludeTestServices: true })((it) => {
    it.effect("starts with one Organization, no Connection, no policy and no Members", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;

        const organization = yield* store.load;

        assert.strictEqual(organization.version, 0);
        assert.isTrue(Option.isNone(organization.policy));
        assert.isTrue(Option.isNone(organization.connection));
        assert.isTrue(Option.isNone(organization.directorySyncedAt));
        assert.deepStrictEqual(organization.members, []);
      }),
    );

    it.effect("saves a policy only against the version it read", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;

        assert.strictEqual(yield* store.savePolicy(policy, 0), "saved");
        assert.strictEqual(yield* store.savePolicy(policy, 0), "stale");

        const organization = yield* store.load;

        assert.strictEqual(organization.version, 1);
        assert.deepStrictEqual(
          Option.map(organization.policy, (saved) => [
            saved.defaultBotPolicy,
            saved.notetakerNameTemplate,
            saved.lobbyTimeoutMinutes,
            saved.aloneLimitMinutes,
            saved.recordLimitMinutes,
            saved.retentionDays,
          ]),
          Option.some(["organized_by_me", "Notes for {Owner}", 15, 3, 120, 90]),
        );
      }),
    );

    it.effect("keeps the first Connection when Admin Consent is given again", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;

        yield* store.saveConnection({
          connectedAt: at("2026-12-04T10:00:00.000Z"),
          connectedBy: Option.some(userId(1)),
        });
        yield* store.saveConnection({
          connectedAt: at("2026-12-05T10:00:00.000Z"),
          connectedBy: Option.some(userId(2)),
        });

        const organization = yield* store.load;
        const connection = Option.getOrThrow(organization.connection);

        assert.strictEqual(organization.version, 1);
        assert.strictEqual(DateTime.formatIso(connection.connectedAt), "2026-12-04T10:00:00.000Z");
        assert.deepStrictEqual(connection.connectedBy, Option.some(userId(1)));
      }),
    );

    it.effect("adds the people a Directory sync lists and bumps the version once", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;
        const syncedAt = at("2026-12-04T03:23:00.000Z");

        const applied = yield* store.applyDirectory(
          { present: [listed(1), listed(2)], leavers: [] },
          syncedAt,
        );

        const organization = yield* store.load;

        assert.isTrue(applied.changed);
        assert.strictEqual(organization.version, 1);
        assert.deepStrictEqual(organization.directorySyncedAt, Option.some(syncedAt));
        assert.deepStrictEqual(organization.members, [
          {
            userId: userId(1),
            objectId: Option.some(objectId(1)),
            name: "Person 1",
            email: "person1@contoso.com",
            addresses: ["person1@contoso.com", "p1@contoso.com"],
            isAdmin: false,
          },
          {
            userId: userId(2),
            objectId: Option.some(objectId(2)),
            name: "Person 2",
            email: "person2@contoso.com",
            addresses: ["person2@contoso.com", "p2@contoso.com"],
            isAdmin: false,
          },
        ]);
      }),
    );

    it.effect("changes nothing when the directory lists the same people again", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;
        const diff = { present: [listed(1), listed(2)], leavers: [] };

        yield* store.applyDirectory(diff, at("2026-12-04T03:23:00.000Z"));
        const again = yield* store.applyDirectory(diff, at("2026-12-05T03:23:00.000Z"));
        const organization = yield* store.load;

        assert.isFalse(again.changed);
        assert.strictEqual(organization.version, 1);
        assert.deepStrictEqual(
          organization.directorySyncedAt,
          Option.some(at("2026-12-05T03:23:00.000Z")),
        );
      }),
    );

    it.effect("updates a renamed Member and counts it as a change", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;

        yield* store.applyDirectory(
          { present: [listed(1)], leavers: [] },
          at("2026-12-04T03:23:00.000Z"),
        );

        const renamed = yield* store.applyDirectory(
          { present: [listed(1, { name: "Person One" })], leavers: [] },
          at("2026-12-05T03:23:00.000Z"),
        );

        assert.isTrue(renamed.changed);
        assert.deepStrictEqual(
          (yield* store.load).members.map((member) => member.name),
          ["Person One"],
        );
      }),
    );

    it.effect("stops a leaver being a Member, takes their Admin role, and lets them rejoin", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;

        yield* store.applyDirectory(
          { present: [listed(1), listed(2)], leavers: [] },
          at("2026-12-04T03:23:00.000Z"),
        );
        yield* store.setAdmin(userId(1), true);
        yield* store.setAdmin(userId(2), true);

        const left = yield* store.applyDirectory(
          { present: [listed(2)], leavers: [userId(1)] },
          at("2026-12-05T03:23:00.000Z"),
        );

        assert.isTrue(left.changed);
        assert.deepStrictEqual(memberIds((yield* store.load).members), [userId(2)]);

        yield* store.applyDirectory(
          { present: [listed(1), listed(2)], leavers: [] },
          at("2026-12-06T03:23:00.000Z"),
        );

        const members = (yield* store.load).members;

        assert.deepStrictEqual(
          members.map((member) => [member.userId, member.isAdmin]),
          [
            [userId(1), false],
            [userId(2), true],
          ],
        );
      }),
    );

    it.effect("adds the Bootstrap Admin only while no Admin exists", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;

        const first = yield* store.addBootstrapAdmin(user(1), at("2026-12-04T09:00:00.000Z"));
        const second = yield* store.addBootstrapAdmin(user(2), at("2026-12-04T09:01:00.000Z"));
        const organization = yield* store.load;

        assert.deepStrictEqual(
          first,
          Option.some({
            userId: userId(1),
            objectId: Option.none(),
            name: "Person 1",
            email: "Person1@Contoso.com",
            addresses: ["person1@contoso.com"],
            isAdmin: true,
          }),
        );
        assert.isTrue(Option.isNone(second));
        assert.deepStrictEqual(memberIds(organization.members), [userId(1)]);
        assert.strictEqual(organization.version, 1);
      }),
    );

    it.effect("makes a current Member the Bootstrap Admin and fills nothing else in", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;

        yield* store.applyDirectory(
          { present: [listed(3)], leavers: [] },
          at("2026-12-04T03:23:00.000Z"),
        );

        const bootstrapped = yield* store.addBootstrapAdmin(
          user(3),
          at("2026-12-04T09:00:00.000Z"),
        );

        assert.deepStrictEqual(
          Option.map(bootstrapped, (member) => [member.objectId, member.email, member.isAdmin]),
          Option.some([Option.some(objectId(3)), "person3@contoso.com", true]),
        );
      }),
    );

    it.effect("never makes a leaver the Bootstrap Admin", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;

        yield* store.applyDirectory(
          { present: [listed(4)], leavers: [] },
          at("2026-12-04T03:23:00.000Z"),
        );
        yield* store.applyDirectory(
          { present: [listed(5)], leavers: [userId(4)] },
          at("2026-12-05T03:23:00.000Z"),
        );

        const bootstrapped = yield* store.addBootstrapAdmin(
          user(4),
          at("2026-12-05T09:00:00.000Z"),
        );

        assert.isTrue(Option.isNone(bootstrapped));
        assert.deepStrictEqual(memberIds((yield* store.load).members), [userId(5)]);
      }),
    );

    it.effect("gives concurrent first calls of the Bootstrap Admin one Member row", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;

        const results = yield* Effect.all(
          Arr.makeBy(CONCURRENT_CALLS, () =>
            store.addBootstrapAdmin(user(1), at("2026-12-04T09:00:00.000Z")),
          ),
          { concurrency: "unbounded" },
        );

        assert.isTrue(results.some(Option.isSome));
        assert.deepStrictEqual(memberIds((yield* store.load).members), [userId(1)]);
      }),
    );

    it.effect("changes the Admin role of current Members only", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;

        yield* store.applyDirectory(
          { present: [listed(1), listed(2)], leavers: [] },
          at("2026-12-04T03:23:00.000Z"),
        );

        assert.strictEqual(yield* store.setAdmin(userId(1), true), "saved");
        assert.strictEqual(yield* store.setAdmin(userId(2), true), "saved");
        assert.strictEqual(yield* store.setAdmin(userId(1), false), "saved");
        assert.strictEqual(yield* store.setAdmin(userId(6), true), "not_a_member");
        assert.deepStrictEqual(
          (yield* store.load).members.map((member) => [member.userId, member.isAdmin]),
          [
            [userId(1), false],
            [userId(2), true],
          ],
        );
      }),
    );

    it.effect("refuses to take the role from the last Admin", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;

        yield* store.applyDirectory(
          { present: [listed(1), listed(2)], leavers: [] },
          at("2026-12-04T03:23:00.000Z"),
        );
        yield* store.setAdmin(userId(1), true);

        assert.strictEqual(yield* store.setAdmin(userId(1), false), "last_admin");
        assert.strictEqual(yield* store.setAdmin(userId(2), false), "saved");
      }),
    );

    it.effect("leaves one Admin when two Admins take each other's role at once", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;

        yield* store.applyDirectory(
          { present: [listed(1), listed(2)], leavers: [] },
          at("2026-12-04T03:23:00.000Z"),
        );
        yield* store.setAdmin(userId(1), true);
        yield* store.setAdmin(userId(2), true);

        const results = yield* Effect.all(
          [store.setAdmin(userId(1), false), store.setAdmin(userId(2), false)],
          {
            concurrency: "unbounded",
          },
        );

        assert.deepStrictEqual(results.toSorted(), ["last_admin", "saved"]);
        assert.strictEqual(
          (yield* store.load).members.filter((member) => member.isAdmin).length,
          1,
        );
      }),
    );

    it.effect("consumes an Admin Consent state once, and never after it expires", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;
        const createdAt = at("2026-12-04T10:00:00.000Z");

        yield* store.createConsentRequest({
          stateHash: "fresh",
          requestedBy: userId(1),
          createdAt,
          expiresAt: DateTime.add(createdAt, { hours: 1 }),
        });
        yield* store.createConsentRequest({
          stateHash: "expired",
          requestedBy: userId(1),
          createdAt,
          expiresAt: DateTime.add(createdAt, { hours: 1 }),
        });

        const now = DateTime.add(createdAt, { minutes: 5 });

        assert.deepStrictEqual(
          yield* store.consumeConsentRequest("fresh", now),
          Option.some(userId(1)),
        );
        assert.isTrue(Option.isNone(yield* store.consumeConsentRequest("fresh", now)));
        assert.isTrue(Option.isNone(yield* store.consumeConsentRequest("unknown", now)));
        assert.isTrue(
          Option.isNone(
            yield* store.consumeConsentRequest("expired", DateTime.add(createdAt, { hours: 1 })),
          ),
        );
      }),
    );

    it.effect("lets one of two concurrent callbacks consume a state", () =>
      Effect.gen(function* () {
        yield* resetOrganization;
        const store = yield* OrganizationStore;
        const createdAt = at("2026-12-04T10:00:00.000Z");

        yield* store.createConsentRequest({
          stateHash: "raced",
          requestedBy: userId(2),
          createdAt,
          expiresAt: DateTime.add(createdAt, { hours: 1 }),
        });

        const results = yield* Effect.all(
          Arr.makeBy(CONCURRENT_CALLS, () =>
            store.consumeConsentRequest("raced", DateTime.add(createdAt, { minutes: 1 })),
          ),
          { concurrency: "unbounded" },
        );

        assert.strictEqual(results.filter(Option.isSome).length, 1);
      }),
    );
  });
});

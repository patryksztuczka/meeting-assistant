import { assert, describe, it } from "@effect/vitest";
import { User, UserId } from "@meeting-assistant/domain/identity/user";
import { OrganizationPolicy } from "@meeting-assistant/domain/organization/organization";
import { DateTime, Effect, Layer, Option, Ref } from "effect";

import { changePolicy, defaultOrganizationPolicy } from "./organization-policy.ts";
import { OrganizationService } from "./organization.service.ts";
import { OrganizationStore } from "./organization.store.ts";
import type {
  AdminChangeResult,
  OrganizationStoreApi,
  StoredOrganization,
} from "./organization.store.ts";
import { EntraObjectId } from "./organization.ts";
import type { MemberRecord } from "./organization.ts";

const ana = new User({ id: UserId.make("user-ana"), name: "Ana Smith", email: "Ana@Contoso.com" });

const ben = new User({ id: UserId.make("user-ben"), name: "Ben Jones", email: "ben@contoso.com" });

const memberOf = (user: User, isAdmin: boolean): MemberRecord => ({
  userId: user.id,
  objectId: Option.some(EntraObjectId.make("00000000-0000-4000-8000-000000000001")),
  name: user.name,
  email: user.email.toLowerCase(),
  addresses: [user.email.toLowerCase()],
  isAdmin,
});

const organizationWith = (
  members: ReadonlyArray<MemberRecord>,
  overrides: Partial<StoredOrganization> = {},
): StoredOrganization => ({
  version: 3,
  policy: Option.none(),
  connection: Option.none(),
  members,
  directorySyncedAt: Option.none(),
  ...overrides,
});

const withOrganization = <A, E>(
  store: Partial<OrganizationStoreApi>,
  test: (organization: OrganizationService["Service"]) => Effect.Effect<A, E>,
  bootstrapAdminEmail: Option.Option<string> = Option.none(),
) =>
  OrganizationService.pipe(
    Effect.flatMap(test),
    Effect.provide(
      OrganizationService.layer({ bootstrapAdminEmail }).pipe(
        Layer.provide(Layer.mock(OrganizationStore, store)),
      ),
    ),
  );

const loads = (organization: StoredOrganization): Partial<OrganizationStoreApi> => ({
  load: Effect.succeed(organization),
});

describe("OrganizationService.requireMember", () => {
  it.effect("returns the Member", () =>
    withOrganization(loads(organizationWith([memberOf(ana, false)])), (organization) =>
      Effect.gen(function* () {
        const member = yield* organization.requireMember(ana);

        assert.strictEqual(member.userId, ana.id);
      }),
    ),
  );

  it.effect("refuses a User who is not a Member", () =>
    withOrganization(loads(organizationWith([memberOf(ana, true)])), (organization) =>
      Effect.gen(function* () {
        const error = yield* organization.requireMember(ben).pipe(Effect.flip);

        assert.strictEqual(error._tag, "NotAMemberError");
        assert.include(error.message, "after the next Directory sync");
      }),
    ),
  );
});

describe("OrganizationService and the Bootstrap Admin", () => {
  const bootstrapped = memberOf(ana, true);

  it.effect("makes the named User a Member and an Admin while no Admin exists", () =>
    Effect.gen(function* () {
      const added = yield* Ref.make<ReadonlyArray<UserId>>([]);

      yield* withOrganization(
        {
          ...loads(organizationWith([memberOf(ben, false)])),
          addBootstrapAdmin: (user) =>
            Effect.as(
              Ref.update(added, (all) => [...all, user.id]),
              Option.some(bootstrapped),
            ),
        },
        (organization) =>
          Effect.gen(function* () {
            const admin = yield* organization.requireAdmin(ana, "connect Microsoft 365");

            assert.deepStrictEqual(admin, bootstrapped);
          }),
        Option.some("ana@contoso.com"),
      );

      assert.deepStrictEqual(yield* Ref.get(added), [ana.id]);
    }),
  );

  it.effect("gives the role back to the named Member when every Admin lost it", () =>
    withOrganization(
      {
        ...loads(organizationWith([memberOf(ana, false), memberOf(ben, false)])),
        addBootstrapAdmin: () => Effect.succeedSome(bootstrapped),
      },
      (organization) =>
        Effect.gen(function* () {
          const admin = yield* organization.requireAdmin(ana, "connect Microsoft 365");

          assert.isTrue(admin.isAdmin);
        }),
      Option.some("ANA@contoso.com"),
    ),
  );

  it.effect("ignores the named email once an Admin exists", () =>
    withOrganization(
      loads(organizationWith([memberOf(ben, true)])),
      (organization) =>
        Effect.gen(function* () {
          const error = yield* organization.requireMember(ana).pipe(Effect.flip);

          assert.strictEqual(error._tag, "NotAMemberError");
        }),
      Option.some("ana@contoso.com"),
    ),
  );

  it.effect("refuses the named User when the store does not add them", () =>
    withOrganization(
      {
        ...loads(organizationWith([])),
        addBootstrapAdmin: () => Effect.succeedNone,
      },
      (organization) =>
        Effect.gen(function* () {
          const error = yield* organization.requireMember(ana).pipe(Effect.flip);

          assert.strictEqual(error._tag, "NotAMemberError");
        }),
      Option.some("ana@contoso.com"),
    ),
  );

  it.effect("makes nobody an Admin when the deployment names no one", () =>
    withOrganization(loads(organizationWith([])), (organization) =>
      Effect.gen(function* () {
        const error = yield* organization
          .requireAdmin(ana, "connect Microsoft 365")
          .pipe(Effect.flip);

        assert.strictEqual(error._tag, "NotAnAdminError");
      }),
    ),
  );
});

describe("OrganizationService.requireAdmin", () => {
  it.effect("refuses a Member who is not an Admin and names the operation", () =>
    withOrganization(
      loads(organizationWith([memberOf(ana, true), memberOf(ben, false)])),
      (organization) =>
        Effect.gen(function* () {
          const error = yield* organization
            .requireAdmin(ben, "change the Organization Policy")
            .pipe(Effect.flip);

          assert.strictEqual(error._tag, "NotAnAdminError");
          assert.strictEqual(
            error.message,
            "Only an Admin can change the Organization Policy. Ask an Admin of your Organization.",
          );
        }),
    ),
  );
});

describe("OrganizationService.snapshot", () => {
  it.effect("gives the default policy until one is saved, with the Connection and Members", () =>
    withOrganization(
      loads(
        organizationWith([memberOf(ana, true)], {
          connection: Option.some({
            connectedAt: DateTime.makeUnsafe("2026-12-04T10:00:00.000Z"),
            connectedBy: Option.some(ana.id),
          }),
        }),
      ),
      (organization) =>
        Effect.gen(function* () {
          const snapshot = yield* organization.snapshot;

          assert.strictEqual(snapshot.version, 3);
          assert.strictEqual(snapshot.policy, defaultOrganizationPolicy);
          assert.deepStrictEqual(
            Option.map(snapshot.connection, ({ connectedAt }) => DateTime.formatIso(connectedAt)),
            Option.some("2026-12-04T10:00:00.000Z"),
          );
          assert.deepStrictEqual(snapshot.members, [memberOf(ana, true)]);
        }),
    ),
  );
});

describe("OrganizationService.getPolicy", () => {
  const saved = changePolicy(defaultOrganizationPolicy, { retentionDays: 30 });

  it.effect("gives a Member the saved policy", () =>
    withOrganization(
      loads(organizationWith([memberOf(ben, false)], { policy: Option.some(saved) })),
      (organization) =>
        Effect.gen(function* () {
          assert.strictEqual((yield* organization.getPolicy(ben)).retentionDays, 30);
        }),
    ),
  );

  it.effect("refuses a User who is not a Member", () =>
    withOrganization(loads(organizationWith([])), (organization) =>
      Effect.gen(function* () {
        const error = yield* organization.getPolicy(ben).pipe(Effect.flip);

        assert.strictEqual(error._tag, "NotAMemberError");
      }),
    ),
  );
});

describe("OrganizationService.setPolicy", () => {
  const recordingSaves = (results: ReadonlyArray<"saved" | "stale">) =>
    Effect.gen(function* () {
      const saves = yield* Ref.make<ReadonlyArray<readonly [OrganizationPolicy, number]>>([]);
      const versions = yield* Ref.make(3);

      const store: Partial<OrganizationStoreApi> = {
        load: Effect.map(Ref.get(versions), (version) =>
          organizationWith([memberOf(ana, true)], { version }),
        ),
        savePolicy: (policy, expectedVersion) =>
          Effect.gen(function* () {
            const done = yield* Ref.modify(saves, (all) => [
              all.length,
              [...all, [policy, expectedVersion] as const],
            ]);

            yield* Ref.update(versions, (version) => version + 1);

            return results[done] ?? "saved";
          }),
      };

      return { store, saves };
    });

  it.effect("saves the changed rules against the version it read", () =>
    Effect.gen(function* () {
      const { store, saves } = yield* recordingSaves(["saved"]);

      const policy = yield* withOrganization(store, (organization) =>
        organization.setPolicy(ana, { lobbyTimeoutMinutes: 10 }),
      );

      assert.strictEqual(policy.lobbyTimeoutMinutes, 10);
      assert.strictEqual(policy.notetakerNameTemplate, "{Owner} Notetaker");
      assert.deepStrictEqual(
        (yield* Ref.get(saves)).map(([saved, version]) => [saved.lobbyTimeoutMinutes, version]),
        [[10, 3]],
      );
    }),
  );

  it.effect("reads again and saves when the Organization changed in between", () =>
    Effect.gen(function* () {
      const { store, saves } = yield* recordingSaves(["stale", "saved"]);

      yield* withOrganization(store, (organization) =>
        organization.setPolicy(ana, { retentionDays: 30 }),
      );

      assert.deepStrictEqual(
        (yield* Ref.get(saves)).map(([, version]) => version),
        [3, 4],
      );
    }),
  );

  it.effect("saves nothing when the rules already have those values", () =>
    Effect.gen(function* () {
      const { store, saves } = yield* recordingSaves([]);

      const policy = yield* withOrganization(store, (organization) =>
        organization.setPolicy(ana, { defaultBotPolicy: "all" }),
      );

      assert.strictEqual(policy.defaultBotPolicy, "all");
      assert.deepStrictEqual(yield* Ref.get(saves), []);
    }),
  );

  it.effect("refuses a Member who is not an Admin", () =>
    withOrganization(
      loads(organizationWith([memberOf(ana, true), memberOf(ben, false)])),
      (organization) =>
        Effect.gen(function* () {
          const error = yield* organization.setPolicy(ben, { retentionDays: 30 }).pipe(Effect.flip);

          assert.strictEqual(error._tag, "NotAnAdminError");
          assert.strictEqual(error.operation, "change the Organization Policy");
        }),
    ),
  );
});

describe("OrganizationService.setMemberRole", () => {
  const roleChange = (result: AdminChangeResult, after: ReadonlyArray<MemberRecord>) => {
    const loadsFirst = [
      organizationWith([memberOf(ana, true), memberOf(ben, false)]),
      organizationWith(after),
    ];

    return Effect.map(Ref.make(0), (calls): Partial<OrganizationStoreApi> => ({
      load: Effect.map(
        Ref.getAndUpdate(calls, (n) => n + 1),
        (n) => loadsFirst[Math.min(n, loadsFirst.length - 1)] ?? organizationWith([]),
      ),
      setAdmin: () => Effect.succeed(result),
    }));
  };

  it.effect("makes a Member an Admin and returns them", () =>
    Effect.gen(function* () {
      const store = yield* roleChange("saved", [memberOf(ana, true), memberOf(ben, true)]);

      const member = yield* withOrganization(store, (organization) =>
        organization.setMemberRole(ana, { userId: ben.id, admin: true }),
      );

      assert.deepStrictEqual(
        [member.userId, member.name, member.email, member.admin],
        [ben.id, "Ben Jones", "ben@contoso.com", true],
      );
    }),
  );

  it.effect("fails with MemberNotFoundError for someone who is not a current Member", () =>
    Effect.gen(function* () {
      const store = yield* roleChange("not_a_member", []);

      const error = yield* withOrganization(store, (organization) =>
        organization.setMemberRole(ana, { userId: UserId.make("user-gone"), admin: true }),
      ).pipe(Effect.flip);

      assert.strictEqual(error._tag, "MemberNotFoundError");
    }),
  );

  it.effect("fails with LastAdminError rather than leave no Admin", () =>
    Effect.gen(function* () {
      const store = yield* roleChange("last_admin", []);

      const error = yield* withOrganization(store, (organization) =>
        organization.setMemberRole(ana, { userId: ana.id, admin: false }),
      ).pipe(Effect.flip);

      assert.strictEqual(error._tag, "LastAdminError");
      assert.strictEqual(
        error.message,
        "This Member is the last Admin. Make another Member an Admin first.",
      );
    }),
  );

  it.effect("refuses a Member who is not an Admin", () =>
    Effect.gen(function* () {
      const store = yield* roleChange("saved", []);

      const error = yield* withOrganization(store, (organization) =>
        organization.setMemberRole(ben, { userId: ben.id, admin: true }),
      ).pipe(Effect.flip);

      assert.strictEqual(error._tag, "NotAnAdminError");
    }),
  );
});

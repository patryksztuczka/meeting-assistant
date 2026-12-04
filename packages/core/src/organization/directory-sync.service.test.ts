import { assert, describe, it } from "@effect/vitest";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { DateTime, Effect, Layer, Option, Ref } from "effect";

import { DirectorySync } from "./directory-sync.service.ts";
import { Directory } from "./directory.ts";
import { DirectoryUnavailableError, UserAccountsUnavailableError } from "./organization.errors.ts";
import { OrganizationStore } from "./organization.store.ts";
import type { OrganizationStoreApi, StoredOrganization } from "./organization.store.ts";
import { EntraObjectId } from "./organization.ts";
import type { DirectoryDiff, DirectoryPerson, MemberRecord } from "./organization.ts";
import { UserAccounts } from "./user-accounts.ts";

const objectId = (n: number) => EntraObjectId.make(`00000000-0000-4000-8000-00000000000${n}`);

const userId = (n: number) => UserId.make(`user-${n}`);

const person = (n: number, overrides: Partial<DirectoryPerson> = {}): DirectoryPerson => ({
  objectId: objectId(n),
  name: `Person ${n}`,
  email: `person${n}@contoso.com`,
  addresses: [`person${n}@contoso.com`],
  kind: "member",
  enabled: true,
  ...overrides,
});

const member = (n: number, isAdmin = false): MemberRecord => ({
  userId: userId(n),
  objectId: Option.some(objectId(n)),
  name: `Person ${n}`,
  email: `person${n}@contoso.com`,
  addresses: [`person${n}@contoso.com`],
  isAdmin,
});

const connected = (members: ReadonlyArray<MemberRecord>): StoredOrganization => ({
  version: 1,
  policy: Option.none(),
  connection: Option.some({
    connectedAt: DateTime.makeUnsafe("2026-12-04T08:00:00.000Z"),
    connectedBy: Option.none(),
  }),
  members,
  directorySyncedAt: Option.none(),
});

interface Recorded {
  readonly diffs: Ref.Ref<ReadonlyArray<DirectoryDiff>>;
  readonly ensured: Ref.Ref<ReadonlyArray<EntraObjectId>>;
  readonly bootstrapped: Ref.Ref<ReadonlyArray<UserId>>;
}

const withSync = <A, E>(
  options: {
    readonly organization: StoredOrganization;
    readonly people: Effect.Effect<ReadonlyArray<DirectoryPerson>, DirectoryUnavailableError>;
    readonly bootstrapAdminEmail?: Option.Option<string>;
    readonly ensure?: (
      person: DirectoryPerson,
    ) => Effect.Effect<UserId, UserAccountsUnavailableError>;
  },
  test: (sync: DirectorySync["Service"], recorded: Recorded) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const recorded: Recorded = {
      diffs: yield* Ref.make<ReadonlyArray<DirectoryDiff>>([]),
      ensured: yield* Ref.make<ReadonlyArray<EntraObjectId>>([]),
      bootstrapped: yield* Ref.make<ReadonlyArray<UserId>>([]),
    };

    const store: Partial<OrganizationStoreApi> = {
      load: Effect.succeed(options.organization),
      applyDirectory: (diff) =>
        Effect.as(
          Ref.update(recorded.diffs, (all) => [...all, diff]),
          { changed: true },
        ),
      addBootstrapAdmin: (user) =>
        Effect.as(
          Ref.update(recorded.bootstrapped, (all) => [...all, user.id]),
          Option.none(),
        ),
    };

    const ensure =
      options.ensure ??
      ((listed: DirectoryPerson) =>
        Effect.as(
          Ref.update(recorded.ensured, (all) => [...all, listed.objectId]),
          UserId.make(`user-${listed.objectId.slice(-1)}`),
        ));

    const layer = DirectorySync.layer({
      bootstrapAdminEmail: options.bootstrapAdminEmail ?? Option.none(),
    }).pipe(
      Layer.provide([
        Layer.mock(OrganizationStore, store),
        Layer.succeed(Directory, { listPeople: options.people }),
        Layer.succeed(UserAccounts, { ensureMicrosoftUser: ensure }),
      ]),
    );

    return yield* DirectorySync.pipe(
      Effect.flatMap((sync) => test(sync, recorded)),
      Effect.provide(layer),
    );
  });

describe("DirectorySync.run", () => {
  it.effect(
    "makes new full members of the tenant Members and leaves out guests and disabled accounts",
    () =>
      withSync(
        {
          organization: connected([member(1)]),
          people: Effect.succeed([
            person(1),
            person(2),
            person(3, { kind: "guest" }),
            person(4, { enabled: false }),
          ]),
        },
        (sync, recorded) =>
          Effect.gen(function* () {
            assert.deepStrictEqual(yield* sync.run, { joined: 1, left: 0, updated: 0 });
            assert.deepStrictEqual(yield* Ref.get(recorded.ensured), [objectId(2)]);
            assert.deepStrictEqual(
              (yield* Ref.get(recorded.diffs)).map((diff) => ({
                present: diff.present.map((listed) => listed.userId),
                leavers: diff.leavers,
              })),
              [{ present: [userId(1), userId(2)], leavers: [] }],
            );
          }),
      ),
  );

  it.effect("makes Members the directory no longer lists leavers", () =>
    withSync(
      {
        organization: connected([member(1, true), member(2), member(3)]),
        people: Effect.succeed([person(1), person(3, { enabled: false })]),
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* sync.run, { joined: 0, left: 2, updated: 0 });
          assert.deepStrictEqual(
            (yield* Ref.get(recorded.diffs)).map((diff) => diff.leavers),
            [[userId(2), userId(3)]],
          );
        }),
    ),
  );

  it.effect("makes the Bootstrap Admin an Admin when no Admin remains", () =>
    withSync(
      {
        organization: connected([member(1, true), member(2)]),
        people: Effect.succeed([person(2)]),
        bootstrapAdminEmail: Option.some("Person2@contoso.com"),
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run;

          assert.deepStrictEqual(yield* Ref.get(recorded.bootstrapped), [userId(2)]);
        }),
    ),
  );

  it.effect("leaves the Admins alone while one remains", () =>
    withSync(
      {
        organization: connected([member(1, true), member(2)]),
        people: Effect.succeed([person(1), person(2)]),
        bootstrapAdminEmail: Option.some("person2@contoso.com"),
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run;

          assert.deepStrictEqual(yield* Ref.get(recorded.bootstrapped), []);
        }),
    ),
  );

  it.effect("reads nothing before Microsoft 365 is connected", () =>
    withSync(
      {
        organization: { ...connected([]), connection: Option.none() },
        people: Effect.die("the directory must not be read"),
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* sync.run, { joined: 0, left: 0, updated: 0 });
          assert.deepStrictEqual(yield* Ref.get(recorded.diffs), []);
        }),
    ),
  );

  it.effect("fails, and changes nobody, when the directory lists no Members", () =>
    withSync(
      {
        organization: connected([member(1, true)]),
        people: Effect.succeed([person(5, { kind: "guest" })]),
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          const error = yield* sync.run.pipe(Effect.flip);

          assert.strictEqual(error._tag, "DirectoryUnavailableError");
          assert.deepStrictEqual(yield* Ref.get(recorded.diffs), []);
        }),
    ),
  );

  it.effect("fails, and changes nobody, when the directory cannot be read", () =>
    withSync(
      {
        organization: connected([member(1, true)]),
        people: Effect.fail(new DirectoryUnavailableError({ cause: "503" })),
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          const error = yield* sync.run.pipe(Effect.flip);

          assert.strictEqual(error._tag, "DirectoryUnavailableError");
          assert.deepStrictEqual(yield* Ref.get(recorded.diffs), []);
        }),
    ),
  );

  it.effect("fails, and changes nobody, when a new person's User cannot be made", () =>
    withSync(
      {
        organization: connected([member(1, true)]),
        people: Effect.succeed([person(1), person(2)]),
        ensure: () => Effect.fail(new UserAccountsUnavailableError({ cause: "auth down" })),
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          const error = yield* sync.run.pipe(Effect.flip);

          assert.strictEqual(error._tag, "UserAccountsUnavailableError");
          assert.deepStrictEqual(yield* Ref.get(recorded.diffs), []);
        }),
    ),
  );
});

import { assert, describe, it } from "@effect/vitest";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { Option } from "effect";

import { bootstrapAdminOf, directoryDiff, isMemberOfTenant } from "./directory-diff.ts";
import { EntraObjectId } from "./organization.ts";
import type { DirectoryMember, DirectoryPerson, MemberRecord } from "./organization.ts";

const objectId = (n: number) => EntraObjectId.make(`00000000-0000-4000-8000-00000000000${n}`);

const person = (overrides: Partial<DirectoryPerson> = {}): DirectoryPerson => ({
  objectId: objectId(1),
  name: "Ana Smith",
  email: "ana@contoso.com",
  addresses: ["ana@contoso.com"],
  kind: "member",
  enabled: true,
  ...overrides,
});

const present = (n: number, overrides: Partial<DirectoryMember> = {}): DirectoryMember => ({
  userId: UserId.make(`user-${n}`),
  objectId: objectId(n),
  name: `Person ${n}`,
  email: `person${n}@contoso.com`,
  addresses: [`person${n}@contoso.com`],
  ...overrides,
});

const stored = (n: number, overrides: Partial<MemberRecord> = {}): MemberRecord => ({
  userId: UserId.make(`user-${n}`),
  objectId: Option.some(objectId(n)),
  name: `Person ${n}`,
  email: `person${n}@contoso.com`,
  addresses: [`person${n}@contoso.com`],
  isAdmin: false,
  ...overrides,
});

describe("isMemberOfTenant", () => {
  it("takes enabled full members of the tenant", () => {
    assert.isTrue(isMemberOfTenant(person()));
  });

  it("never takes an Entra guest", () => {
    assert.isFalse(isMemberOfTenant(person({ kind: "guest" })));
  });

  it("never takes a disabled account", () => {
    assert.isFalse(isMemberOfTenant(person({ enabled: false })));
  });
});

describe("directoryDiff", () => {
  it("counts people not yet Members as joined", () => {
    const { diff, result } = directoryDiff([stored(1)], [present(1), present(2)]);

    assert.deepStrictEqual(diff.present, [present(1), present(2)]);
    assert.deepStrictEqual(diff.leavers, []);
    assert.deepStrictEqual(result, { joined: 1, left: 0, updated: 0 });
  });

  it("makes Members the directory no longer lists leavers", () => {
    const { diff, result } = directoryDiff([stored(1), stored(2), stored(3)], [present(2)]);

    assert.deepStrictEqual(diff.leavers, [UserId.make("user-1"), UserId.make("user-3")]);
    assert.deepStrictEqual(result, { joined: 0, left: 2, updated: 0 });
  });

  it("counts a Member whose name, email, addresses or object id changed as updated", () => {
    const { result } = directoryDiff(
      [stored(1), stored(2), stored(3), stored(4, { objectId: Option.none() }), stored(5)],
      [
        present(1, { name: "Renamed" }),
        present(2, { email: "new@contoso.com" }),
        present(3, { addresses: ["person3@contoso.com", "alias@contoso.com"] }),
        present(4),
        present(5),
      ],
    );

    assert.deepStrictEqual(result, { joined: 0, left: 0, updated: 4 });
  });
});

describe("bootstrapAdminOf", () => {
  const email = Option.some("Person2@Contoso.com");

  it("finds the Bootstrap Admin among the listed people when no Admin remains", () => {
    assert.deepStrictEqual(
      bootstrapAdminOf(email, [present(1), present(2)], false),
      Option.some(present(2)),
    );
  });

  it("matches any of the person's addresses, ignoring case", () => {
    const aliased = present(3, { addresses: ["person3@contoso.com", "person2@contoso.com"] });

    assert.deepStrictEqual(bootstrapAdminOf(email, [aliased], false), Option.some(aliased));
  });

  it("finds nobody while an Admin remains", () => {
    assert.isTrue(Option.isNone(bootstrapAdminOf(email, [present(2)], true)));
  });

  it("finds nobody when the deployment names no Bootstrap Admin", () => {
    assert.isTrue(Option.isNone(bootstrapAdminOf(Option.none(), [present(2)], false)));
  });
});

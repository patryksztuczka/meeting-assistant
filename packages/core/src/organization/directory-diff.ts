import { Array as Arr, Option } from "effect";

import { isBootstrapAdmin } from "./bootstrap-admin.ts";
import type {
  DirectoryDiff,
  DirectoryMember,
  DirectoryPerson,
  DirectorySyncResult,
  MemberRecord,
} from "./organization.ts";

export interface DirectoryChanges {
  readonly diff: DirectoryDiff;
  readonly result: DirectorySyncResult;
}

export const isMemberOfTenant = (person: DirectoryPerson): boolean =>
  person.kind === "member" && person.enabled;

const sameAddresses = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((address, index) => address === right[index]);

const differs = (member: MemberRecord, listed: DirectoryMember) =>
  !Option.contains(member.objectId, listed.objectId) ||
  member.name !== listed.name ||
  member.email !== listed.email ||
  !sameAddresses(member.addresses, listed.addresses);

export const directoryDiff = (
  current: ReadonlyArray<MemberRecord>,
  present: ReadonlyArray<DirectoryMember>,
): DirectoryChanges => {
  const currentById = new Map(current.map((member) => [member.userId, member]));
  const presentIds = new Set(present.map((listed) => listed.userId));

  const leavers = current.flatMap((member) =>
    presentIds.has(member.userId) ? [] : [member.userId],
  );

  const joined = present.filter((listed) => !currentById.has(listed.userId));

  const updated = present.filter((listed) => {
    const member = currentById.get(listed.userId);

    return member !== undefined && differs(member, listed);
  });

  return {
    diff: { present, leavers },
    result: { joined: joined.length, left: leavers.length, updated: updated.length },
  };
};

export const bootstrapAdminOf = (
  bootstrapAdminEmail: Option.Option<string>,
  present: ReadonlyArray<DirectoryMember>,
  adminRemains: boolean,
): Option.Option<DirectoryMember> =>
  adminRemains
    ? Option.none()
    : Arr.findFirst(present, (listed) =>
        isBootstrapAdmin(bootstrapAdminEmail, [listed.email, ...listed.addresses]),
      );

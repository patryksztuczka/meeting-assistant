import { User } from "@meeting-assistant/domain/identity/user";
import type { UserId } from "@meeting-assistant/domain/identity/user";
import { Context, DateTime, Effect, Layer, Option } from "effect";

import { bootstrapAdminOf, directoryDiff, isMemberOfTenant } from "./directory-diff.ts";
import { Directory } from "./directory.ts";
import { DirectoryUnavailableError } from "./organization.errors.ts";
import type { UserAccountsUnavailableError } from "./organization.errors.ts";
import { OrganizationStore } from "./organization.store.ts";
import type {
  DirectoryMember,
  DirectoryPerson,
  DirectorySyncResult,
  EntraObjectId,
  OrganizationSettings,
} from "./organization.ts";
import { UserAccounts } from "./user-accounts.ts";

export interface DirectorySyncApi {
  readonly run: Effect.Effect<
    DirectorySyncResult,
    DirectoryUnavailableError | UserAccountsUnavailableError
  >;
}

const ACCOUNT_CONCURRENCY = 4;

const nothingSynced: DirectorySyncResult = { joined: 0, left: 0, updated: 0 };

const toDirectoryMember = (person: DirectoryPerson, userId: UserId): DirectoryMember => ({
  userId,
  objectId: person.objectId,
  name: person.name,
  email: person.email,
  addresses: person.addresses,
});

const make = (settings: OrganizationSettings) =>
  Effect.gen(function* () {
    const directory = yield* Directory;
    const accounts = yield* UserAccounts;
    const store = yield* OrganizationStore;

    const run = Effect.gen(function* () {
      const organization = yield* store.load;

      if (Option.isNone(organization.connection)) {
        yield* Effect.logInfo("Directory sync skipped: Microsoft 365 is not connected");

        return nothingSynced;
      }

      const people = (yield* directory.listPeople).filter(isMemberOfTenant);

      if (people.length === 0) {
        return yield* new DirectoryUnavailableError({
          cause: "The directory listed no Members, so nobody was made a leaver",
        });
      }

      const known = new Map<EntraObjectId, UserId>(
        organization.members.flatMap((member) =>
          Option.match(member.objectId, {
            onNone: () => [],
            onSome: (objectId) => [[objectId, member.userId] as const],
          }),
        ),
      );

      const present = yield* Effect.forEach(
        people,
        (person) =>
          Option.match(Option.fromUndefinedOr(known.get(person.objectId)), {
            onSome: Effect.succeed,
            onNone: () => accounts.ensureMicrosoftUser(person),
          }).pipe(Effect.map((userId) => toDirectoryMember(person, userId))),
        { concurrency: ACCOUNT_CONCURRENCY },
      );

      const { diff, result } = directoryDiff(organization.members, present);
      const now = yield* DateTime.now;

      yield* store.applyDirectory(diff, now);

      const adminRemains = organization.members.some(
        (member) => member.isAdmin && !diff.leavers.includes(member.userId),
      );

      const bootstrapAdmin = bootstrapAdminOf(settings.bootstrapAdminEmail, present, adminRemains);

      if (Option.isSome(bootstrapAdmin)) {
        const { userId, name, email } = bootstrapAdmin.value;

        yield* store.addBootstrapAdmin(new User({ id: userId, name, email }), now);
      }

      yield* Effect.logInfo("Directory synced", result);

      return result;
    }).pipe(Effect.withSpan("DirectorySync.run"));

    return { run };
  });

export class DirectorySync extends Context.Service<DirectorySync, DirectorySyncApi>()(
  "meeting-assistant/core/organization/DirectorySync",
) {
  static readonly layer = (settings: OrganizationSettings) => Layer.effect(this, make(settings));
}

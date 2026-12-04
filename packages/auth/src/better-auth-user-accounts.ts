import { UserAccounts, UserAccountsUnavailableError } from "@meeting-assistant/core/organization";
import type { DirectoryPerson } from "@meeting-assistant/core/organization";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { Effect, Layer } from "effect";

import { Auth } from "./better-auth.ts";
import type { DirectoryUser } from "./directory-users.ts";

const directoryUserOf = (person: DirectoryPerson): DirectoryUser => ({
  objectId: person.objectId,
  name: person.name,
  email: person.email,
});

export class BetterAuthUserAccounts {
  static readonly layer = Layer.effect(
    UserAccounts,
    Effect.gen(function* () {
      const auth = yield* Auth;

      return UserAccounts.of({
        ensureMicrosoftUser: (person) =>
          auth.ensureDirectoryUser(directoryUserOf(person)).pipe(
            Effect.map((userId) => UserId.make(userId)),
            Effect.mapError((cause) => new UserAccountsUnavailableError({ cause })),
            Effect.withSpan("BetterAuthUserAccounts.ensureMicrosoftUser"),
          ),
      });
    }),
  );
}

import type { UserId } from "@meeting-assistant/domain/identity/user";
import { Context } from "effect";
import type { Effect } from "effect";

import type { UserAccountsUnavailableError } from "./organization.errors.ts";
import type { DirectoryPerson } from "./organization.ts";

export interface UserAccountsApi {
  readonly ensureMicrosoftUser: (
    person: DirectoryPerson,
  ) => Effect.Effect<UserId, UserAccountsUnavailableError>;
}

export class UserAccounts extends Context.Service<UserAccounts, UserAccountsApi>()(
  "meeting-assistant/core/organization/UserAccounts",
) {}

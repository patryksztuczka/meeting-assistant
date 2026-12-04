import { Context } from "effect";
import type { Effect } from "effect";

import type {
  DirectoryUnavailableError,
  UserAccountsUnavailableError,
} from "./organization.errors.ts";
import type { DirectorySyncResult } from "./organization.ts";

export interface DirectorySyncApi {
  readonly run: Effect.Effect<
    DirectorySyncResult,
    DirectoryUnavailableError | UserAccountsUnavailableError
  >;
}

export class DirectorySync extends Context.Service<DirectorySync, DirectorySyncApi>()(
  "meeting-assistant/core/organization/DirectorySync",
) {}

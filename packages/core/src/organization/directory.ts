import { Context } from "effect";
import type { Effect } from "effect";

import type { DirectoryUnavailableError } from "./organization.errors.ts";
import type { DirectoryPerson } from "./organization.ts";

export interface DirectoryApi {
  readonly listPeople: Effect.Effect<ReadonlyArray<DirectoryPerson>, DirectoryUnavailableError>;
}

export class Directory extends Context.Service<Directory, DirectoryApi>()(
  "meeting-assistant/core/organization/Directory",
) {}

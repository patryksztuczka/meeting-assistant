import { Context, Schema } from "effect";
import type { Effect } from "effect";

import type { OrganizationJobPublishError } from "./organization.errors.ts";

export const DirectorySyncRequested = Schema.TaggedStruct("DirectorySyncRequested", {});

export type DirectorySyncRequested = typeof DirectorySyncRequested.Type;

export interface OrganizationJobsApi {
  readonly requestDirectorySync: Effect.Effect<void, OrganizationJobPublishError>;
}

export class OrganizationJobs extends Context.Service<OrganizationJobs, OrganizationJobsApi>()(
  "meeting-assistant/core/organization/OrganizationJobs",
) {}

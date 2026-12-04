import type { User, UserId } from "@meeting-assistant/domain/identity/user";
import type { OrganizationPolicy } from "@meeting-assistant/domain/organization/organization";
import { Context } from "effect";
import type { DateTime, Effect, Option } from "effect";

import type { DirectoryDiff, MemberRecord } from "./organization.ts";

export interface StoredConnection {
  readonly tenantId: string;
  readonly connectedAt: DateTime.Utc;
  readonly connectedBy: Option.Option<UserId>;
}

export interface StoredOrganization {
  readonly version: number;
  readonly policy: Option.Option<OrganizationPolicy>;
  readonly connection: Option.Option<StoredConnection>;
  readonly members: ReadonlyArray<MemberRecord>;
  readonly directorySyncedAt: Option.Option<DateTime.Utc>;
}

export interface ConsentRequest {
  readonly stateHash: string;
  readonly requestedBy: UserId;
  readonly createdAt: DateTime.Utc;
  readonly expiresAt: DateTime.Utc;
}

export type PolicySaveResult = "saved" | "stale";

export type AdminChangeResult = "saved" | "not_a_member" | "last_admin";

export interface OrganizationStoreApi {
  readonly load: Effect.Effect<StoredOrganization>;
  readonly savePolicy: (
    policy: OrganizationPolicy,
    expectedVersion: number,
  ) => Effect.Effect<PolicySaveResult>;
  readonly saveConnection: (connection: StoredConnection) => Effect.Effect<void>;
  readonly applyDirectory: (
    diff: DirectoryDiff,
    at: DateTime.Utc,
  ) => Effect.Effect<{ readonly changed: boolean }>;
  readonly addBootstrapAdmin: (user: User, at: DateTime.Utc) => Effect.Effect<MemberRecord>;
  readonly setAdmin: (
    userId: UserId,
    admin: boolean,
    at: DateTime.Utc,
  ) => Effect.Effect<AdminChangeResult>;
  readonly createConsentRequest: (request: ConsentRequest) => Effect.Effect<void>;
  readonly consumeConsentRequest: (
    stateHash: string,
    now: DateTime.Utc,
  ) => Effect.Effect<Option.Option<UserId>>;
}

export class OrganizationStore extends Context.Service<OrganizationStore, OrganizationStoreApi>()(
  "meeting-assistant/core/organization/OrganizationStore",
) {}

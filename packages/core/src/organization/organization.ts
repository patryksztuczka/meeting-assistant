import type { UserId } from "@meeting-assistant/domain/identity/user";
import type { OrganizationPolicy } from "@meeting-assistant/domain/organization/organization";
import { Schema } from "effect";
import type { DateTime, Option } from "effect";

export const EntraObjectId = Schema.String.check(Schema.isUUID()).pipe(
  Schema.brand("EntraObjectId"),
);

export type EntraObjectId = typeof EntraObjectId.Type;

export interface MemberRecord {
  readonly userId: UserId;
  readonly objectId: Option.Option<EntraObjectId>;
  readonly name: string;
  readonly email: string;
  readonly addresses: ReadonlyArray<string>;
  readonly isAdmin: boolean;
}

export interface OrganizationSettings {
  readonly bootstrapAdminEmail: Option.Option<string>;
}

export interface Connection {
  readonly connectedAt: DateTime.Utc;
}

export interface OrganizationSnapshot {
  readonly version: number;
  readonly policy: OrganizationPolicy;
  readonly connection: Option.Option<Connection>;
  readonly members: ReadonlyArray<MemberRecord>;
}

export const DirectoryPersonKind = Schema.Literals(["member", "guest"]);

export type DirectoryPersonKind = typeof DirectoryPersonKind.Type;

export interface DirectoryPerson {
  readonly objectId: EntraObjectId;
  readonly name: string;
  readonly email: string;
  readonly addresses: ReadonlyArray<string>;
  readonly kind: DirectoryPersonKind;
  readonly enabled: boolean;
}

export interface DirectoryMember {
  readonly userId: UserId;
  readonly objectId: EntraObjectId;
  readonly name: string;
  readonly email: string;
  readonly addresses: ReadonlyArray<string>;
}

export interface DirectoryDiff {
  readonly present: ReadonlyArray<DirectoryMember>;
  readonly leavers: ReadonlyArray<UserId>;
}

export interface DirectorySyncResult {
  readonly joined: number;
  readonly left: number;
  readonly updated: number;
}

export interface AdminConsentCallback {
  readonly state: Option.Option<string>;
  readonly tenant: Option.Option<string>;
  readonly error: Option.Option<string>;
}

export const ConnectionOutcome = Schema.Literals([
  "connected",
  "refused",
  "invalid",
  "not_granted",
]);

export type ConnectionOutcome = typeof ConnectionOutcome.Type;

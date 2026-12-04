import type { User } from "@meeting-assistant/domain/identity/user";
import type {
  ConnectionLink,
  Member,
  MemberRoleChange,
  OrganizationPolicy,
  OrganizationPolicyChange,
} from "@meeting-assistant/domain/organization/organization";
import type {
  LastAdminError,
  MemberNotFoundError,
  NotAMemberError,
  NotAnAdminError,
} from "@meeting-assistant/domain/organization/organization.errors";
import { Context, Effect, Layer, Option } from "effect";

import { defaultOrganizationPolicy } from "./organization-policy.ts";
import type {
  AdminConsentCallback,
  ConnectionOutcome,
  MemberRecord,
  OrganizationSnapshot,
} from "./organization.ts";

export interface OrganizationServiceApi {
  readonly snapshot: Effect.Effect<OrganizationSnapshot>;
  readonly requireMember: (user: User) => Effect.Effect<MemberRecord, NotAMemberError>;
  readonly requireAdmin: (
    user: User,
    operation: string,
  ) => Effect.Effect<MemberRecord, NotAnAdminError>;
  readonly getPolicy: (user: User) => Effect.Effect<OrganizationPolicy, NotAMemberError>;
  readonly setPolicy: (
    user: User,
    change: OrganizationPolicyChange,
  ) => Effect.Effect<OrganizationPolicy, NotAnAdminError>;
  readonly setMemberRole: (
    user: User,
    change: MemberRoleChange,
  ) => Effect.Effect<Member, NotAnAdminError | MemberNotFoundError | LastAdminError>;
  readonly startConnection: (user: User) => Effect.Effect<ConnectionLink, NotAnAdminError>;
  readonly completeConnection: (callback: AdminConsentCallback) => Effect.Effect<ConnectionOutcome>;
  readonly requestDirectorySync: Effect.Effect<void>;
}

const notBuilt = (method: string) => Effect.die(`OrganizationService.${method} is not built yet`);

export class OrganizationService extends Context.Service<
  OrganizationService,
  OrganizationServiceApi
>()("meeting-assistant/core/organization/OrganizationService", {
  make: Effect.succeed({
    snapshot: Effect.succeed({
      version: 0,
      policy: defaultOrganizationPolicy,
      connection: Option.none(),
      members: [],
    }).pipe(Effect.withSpan("OrganizationService.snapshot")),
    requireMember: () => notBuilt("requireMember"),
    requireAdmin: () => notBuilt("requireAdmin"),
    getPolicy: () => notBuilt("getPolicy"),
    setPolicy: () => notBuilt("setPolicy"),
    setMemberRole: () => notBuilt("setMemberRole"),
    startConnection: () => notBuilt("startConnection"),
    completeConnection: () => notBuilt("completeConnection"),
    requestDirectorySync: notBuilt("requestDirectorySync"),
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}

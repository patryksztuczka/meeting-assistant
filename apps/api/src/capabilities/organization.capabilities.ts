import { implement } from "@meeting-assistant/capability";
import { ConnectionService, OrganizationService } from "@meeting-assistant/core/organization";
import { CurrentUser } from "@meeting-assistant/domain/identity/current-user";
import {
  ConnectMicrosoftTenant,
  GetOrgPolicy,
  SetMemberRole,
  SetOrgPolicy,
} from "@meeting-assistant/domain/organization/organization.contracts";
import { Effect } from "effect";

export const OrganizationCapabilities = [
  implement(ConnectMicrosoftTenant, () =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const connections = yield* ConnectionService;

      return yield* connections.startConnection(user);
    }),
  ),
  implement(GetOrgPolicy, () =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const organization = yield* OrganizationService;

      return yield* organization.getPolicy(user);
    }),
  ),
  implement(SetOrgPolicy, (change) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const organization = yield* OrganizationService;

      return yield* organization.setPolicy(user, change);
    }),
  ),
  implement(SetMemberRole, (change) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const organization = yield* OrganizationService;

      return yield* organization.setMemberRole(user, change);
    }),
  ),
] as const;

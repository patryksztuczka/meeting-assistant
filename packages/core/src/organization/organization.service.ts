import type { User } from "@meeting-assistant/domain/identity/user";
import { Member } from "@meeting-assistant/domain/organization/organization";
import type {
  MemberRoleChange,
  OrganizationPolicy,
  OrganizationPolicyChange,
} from "@meeting-assistant/domain/organization/organization";
import {
  LastAdminError,
  MemberNotFoundError,
  NotAMemberError,
  NotAnAdminError,
} from "@meeting-assistant/domain/organization/organization.errors";
import { Array as Arr, Context, DateTime, Effect, Layer, Option } from "effect";

import { isBootstrapAdmin } from "./bootstrap-admin.ts";
import { changePolicy, defaultOrganizationPolicy, samePolicy } from "./organization-policy.ts";
import { OrganizationStore } from "./organization.store.ts";
import type { StoredOrganization } from "./organization.store.ts";
import type { MemberRecord, OrganizationSettings, OrganizationSnapshot } from "./organization.ts";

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
}

const POLICY_SAVE_ATTEMPTS = 5;

const policyOf = (organization: StoredOrganization) =>
  Option.getOrElse(organization.policy, () => defaultOrganizationPolicy);

const toMember = (record: MemberRecord) =>
  new Member({
    userId: record.userId,
    name: record.name,
    email: record.email,
    admin: record.isAdmin,
  });

const make = (settings: OrganizationSettings) =>
  Effect.gen(function* () {
    const store = yield* OrganizationStore;

    const memberIn = Effect.fnUntraced(function* (user: User) {
      const organization = yield* store.load;
      const member = Arr.findFirst(organization.members, (record) => record.userId === user.id);
      const adminExists = organization.members.some((record) => record.isAdmin);

      const addresses = Option.match(member, {
        onNone: () => [user.email],
        onSome: (record) => [user.email, ...record.addresses],
      });

      if (!adminExists && isBootstrapAdmin(settings.bootstrapAdminEmail, addresses)) {
        const bootstrapped = yield* store.addBootstrapAdmin(user, yield* DateTime.now);

        if (Option.isSome(bootstrapped)) {
          yield* Effect.logInfo("Bootstrap Admin recognised", { userId: user.id });

          return { organization, member: bootstrapped };
        }
      }

      return { organization, member };
    });

    const requireMember = Effect.fn("OrganizationService.requireMember")(function* (user: User) {
      const { member } = yield* memberIn(user);

      return yield* Effect.fromOption(member).pipe(Effect.mapError(() => new NotAMemberError()));
    });

    const requireAdmin = Effect.fn("OrganizationService.requireAdmin")(function* (
      user: User,
      operation: string,
    ) {
      const { member } = yield* memberIn(user);

      if (Option.isNone(member) || !member.value.isAdmin) {
        return yield* new NotAnAdminError({ operation });
      }

      return member.value;
    });

    const snapshot = store.load.pipe(
      Effect.map((organization): OrganizationSnapshot => ({
        version: organization.version,
        policy: policyOf(organization),
        connection: Option.map(organization.connection, ({ connectedAt }) => ({ connectedAt })),
        members: organization.members,
      })),
      Effect.withSpan("OrganizationService.snapshot"),
    );

    const getPolicy = Effect.fn("OrganizationService.getPolicy")(function* (user: User) {
      const { organization, member } = yield* memberIn(user);

      if (Option.isNone(member)) {
        return yield* new NotAMemberError();
      }

      return policyOf(organization);
    });

    const setPolicy = Effect.fn("OrganizationService.setPolicy")(function* (
      user: User,
      change: OrganizationPolicyChange,
    ) {
      yield* requireAdmin(user, "change the Organization Policy");

      for (let attempt = 1; attempt <= POLICY_SAVE_ATTEMPTS; attempt++) {
        const organization = yield* store.load;
        const current = policyOf(organization);
        const changed = changePolicy(current, change);

        if (samePolicy(current, changed)) {
          return current;
        }

        if ((yield* store.savePolicy(changed, organization.version)) === "saved") {
          return changed;
        }
      }

      return yield* Effect.die(
        `The Organization kept changing during ${POLICY_SAVE_ATTEMPTS} attempts to save its policy`,
      );
    });

    const setMemberRole = Effect.fn("OrganizationService.setMemberRole")(function* (
      user: User,
      change: MemberRoleChange,
    ) {
      yield* requireAdmin(user, "make a Member an Admin or take the role away");

      const result = yield* store.setAdmin(change.userId, change.admin);

      if (result === "last_admin") {
        return yield* new LastAdminError({ userId: change.userId });
      }

      const member =
        result === "saved"
          ? Arr.findFirst((yield* store.load).members, (record) => record.userId === change.userId)
          : Option.none();

      if (Option.isNone(member)) {
        return yield* new MemberNotFoundError({ userId: change.userId });
      }

      return toMember(member.value);
    });

    return { snapshot, requireMember, requireAdmin, getPolicy, setPolicy, setMemberRole };
  });

export class OrganizationService extends Context.Service<
  OrganizationService,
  OrganizationServiceApi
>()("meeting-assistant/core/organization/OrganizationService") {
  static readonly layer = (settings: OrganizationSettings) => Layer.effect(this, make(settings));
}

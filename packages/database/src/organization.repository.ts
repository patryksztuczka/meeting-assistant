import { EntraObjectId, OrganizationStore } from "@meeting-assistant/core/organization";
import type {
  ConsentRequest,
  DirectoryDiff,
  MemberRecord,
  StoredConnection,
} from "@meeting-assistant/core/organization";
import { UserId } from "@meeting-assistant/domain/identity/user";
import type { User } from "@meeting-assistant/domain/identity/user";
import { OrganizationPolicy } from "@meeting-assistant/domain/organization/organization";
import { DateTime, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

const OptionalTime = Schema.OptionFromNullOr(Schema.DateTimeUtcFromDate);

const OrganizationRow = Schema.Struct({
  version: Schema.Int,
  policy: Schema.OptionFromNullOr(OrganizationPolicy),
  connectedAt: OptionalTime,
  connectedBy: Schema.OptionFromNullOr(UserId),
  directorySyncedAt: OptionalTime,
});

const MemberRow = Schema.Struct({
  userId: UserId,
  objectId: Schema.OptionFromNullOr(EntraObjectId),
  name: Schema.String,
  email: Schema.String,
  addresses: Schema.Array(Schema.String),
  isAdmin: Schema.Boolean,
});

const InsertMember = Schema.Struct({
  userId: UserId,
  entraObjectId: Schema.OptionFromNullOr(EntraObjectId),
  name: Schema.String,
  email: Schema.String,
  addresses: Schema.Array(Schema.String),
  isAdmin: Schema.Boolean,
  joinedAt: Schema.DateTimeUtcFromDate,
});

const SavePolicy = Schema.Struct({
  policy: Schema.fromJsonString(OrganizationPolicy),
  expectedVersion: Schema.Int,
});

const SaveConnection = Schema.Struct({
  connectedAt: Schema.DateTimeUtcFromDate,
  connectedBy: Schema.OptionFromNullOr(UserId),
});

const Leavers = Schema.Struct({
  userIds: Schema.Array(UserId),
  at: Schema.DateTimeUtcFromDate,
});

const DirectorySynced = Schema.Struct({
  changed: Schema.Boolean,
  at: Schema.DateTimeUtcFromDate,
});

const InsertConsentRequest = Schema.Struct({
  stateHash: Schema.String,
  requestedBy: UserId,
  createdAt: Schema.DateTimeUtcFromDate,
  expiresAt: Schema.DateTimeUtcFromDate,
});

const ConsumeConsentRequest = Schema.Struct({
  stateHash: Schema.String,
  now: Schema.DateTimeUtcFromDate,
});

const RoleChange = Schema.Struct({ userId: UserId, admin: Schema.Boolean });

const UserIdRow = Schema.Struct({ userId: UserId });

const AdminRow = Schema.Struct({ isAdmin: Schema.Boolean });

const AdminCount = Schema.Struct({ admins: Schema.Int });

export const OrganizationRepositoryLayer = Layer.effect(
  OrganizationStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const memberColumns = sql`
      "userId", "entraObjectId" as "objectId", "name", "email", "addresses", "isAdmin"
    `;

    const lockOrganization = sql`select 1 from "organizations" where "id" = 1 for update`;

    const bumpVersion = sql`update "organizations" set "version" = "version" + 1 where "id" = 1`;

    const findOrganization = SqlSchema.findOne({
      Request: Schema.Void,
      Result: OrganizationRow,
      execute: () => sql`
        select "version", "policy", "connectedAt", "connectedBy", "directorySyncedAt"
        from "organizations" where "id" = 1
      `,
    });

    const findCurrentMembers = SqlSchema.findAll({
      Request: Schema.Void,
      Result: MemberRow,
      execute: () => sql`
        select ${memberColumns} from "members"
        where "leftAt" is null
        order by "name", "userId"
      `,
    });

    const countAdmins = SqlSchema.findOne({
      Request: Schema.Void,
      Result: AdminCount,
      execute: () => sql`
        select count(*)::int as "admins" from "members" where "isAdmin" and "leftAt" is null
      `,
    });

    const findCurrentMember = SqlSchema.findOneOption({
      Request: UserId,
      Result: AdminRow,
      execute: (userId) => sql`
        select "isAdmin" from "members" where "userId" = ${userId} and "leftAt" is null
      `,
    });

    const updatePolicy = SqlSchema.findOneOption({
      Request: SavePolicy,
      Result: Schema.Struct({ version: Schema.Int }),
      execute: ({ policy, expectedVersion }) => sql`
        update "organizations" set "policy" = ${policy}, "version" = "version" + 1
        where "id" = 1 and "version" = ${expectedVersion}
        returning "version"
      `,
    });

    const updateConnection = SqlSchema.void({
      Request: SaveConnection,
      execute: ({ connectedAt, connectedBy }) => sql`
        update "organizations" set
          "version" = "version" + case when "connectedAt" is null then 1 else 0 end,
          "connectedAt" = coalesce("connectedAt", ${connectedAt}),
          "connectedBy" = case when "connectedAt" is null then ${connectedBy} else "connectedBy" end
        where "id" = 1
      `,
    });

    const upsertListed = SqlSchema.findAll({
      Request: Schema.Array(InsertMember),
      Result: UserIdRow,
      execute: (rows) => sql`
        insert into "members" ${sql.insert(rows)}
        on conflict ("userId") do update set
          "entraObjectId" = excluded."entraObjectId",
          "name" = excluded."name",
          "email" = excluded."email",
          "addresses" = excluded."addresses",
          "isAdmin" = "members"."isAdmin" and "members"."leftAt" is null,
          "joinedAt" = case when "members"."leftAt" is null then "members"."joinedAt" else excluded."joinedAt" end,
          "leftAt" = null
        where "members"."leftAt" is not null
           or ("members"."entraObjectId", "members"."name", "members"."email", "members"."addresses")
              is distinct from (excluded."entraObjectId", excluded."name", excluded."email", excluded."addresses")
        returning "userId"
      `,
    });

    const markLeavers = SqlSchema.findAll({
      Request: Leavers,
      Result: UserIdRow,
      execute: ({ userIds, at }) => sql`
        update "members" set "leftAt" = ${at}, "isAdmin" = false
        where "leftAt" is null and ${sql.in("userId", userIds)}
        returning "userId"
      `,
    });

    const recordDirectorySync = SqlSchema.void({
      Request: DirectorySynced,
      execute: ({ changed, at }) => sql`
        update "organizations" set
          "directorySyncedAt" = ${at},
          "version" = "version" + ${changed ? 1 : 0}
        where "id" = 1
      `,
    });

    const upsertBootstrapAdmin = SqlSchema.findOneOption({
      Request: InsertMember,
      Result: MemberRow,
      execute: (row) => sql`
        insert into "members" ${sql.insert(row)}
        on conflict ("userId") do update set "isAdmin" = true
        where "members"."leftAt" is null
        returning ${memberColumns}
      `,
    });

    const updateAdmin = SqlSchema.void({
      Request: RoleChange,
      execute: ({ userId, admin }) => sql`
        update "members" set "isAdmin" = ${admin} where "userId" = ${userId}
      `,
    });

    const insertConsentRequest = SqlSchema.void({
      Request: InsertConsentRequest,
      execute: (row) => sql`insert into "admin_consent_requests" ${sql.insert(row)}`,
    });

    const consumeConsentRequest = SqlSchema.findOneOption({
      Request: ConsumeConsentRequest,
      Result: Schema.Struct({ requestedBy: UserId }),
      execute: ({ stateHash, now }) => sql`
        update "admin_consent_requests" set "consumedAt" = ${now}
        where "stateHash" = ${stateHash} and "consumedAt" is null and "expiresAt" > ${now}
        returning "requestedBy"
      `,
    });

    const load = Effect.gen(function* () {
      const organization = yield* findOrganization(undefined);
      const members = yield* findCurrentMembers(undefined);

      return {
        version: organization.version,
        policy: organization.policy,
        connection: Option.map(organization.connectedAt, (connectedAt) => ({
          connectedAt,
          connectedBy: organization.connectedBy,
        })),
        members,
        directorySyncedAt: organization.directorySyncedAt,
      };
    });

    const applyDirectory = Effect.fnUntraced(function* (diff: DirectoryDiff, at: DateTime.Utc) {
      yield* lockOrganization;

      const listed =
        diff.present.length === 0
          ? []
          : yield* upsertListed(
              diff.present.map((member) => ({
                userId: member.userId,
                entraObjectId: Option.some(member.objectId),
                name: member.name,
                email: member.email,
                addresses: member.addresses,
                isAdmin: false,
                joinedAt: at,
              })),
            );

      const left =
        diff.leavers.length === 0 ? [] : yield* markLeavers({ userIds: diff.leavers, at });

      const changed = listed.length > 0 || left.length > 0;

      yield* recordDirectorySync({ changed, at });

      return { changed };
    });

    const addBootstrapAdmin = Effect.fnUntraced(function* (user: User, at: DateTime.Utc) {
      yield* lockOrganization;

      if ((yield* countAdmins(undefined)).admins > 0) {
        return Option.none<MemberRecord>();
      }

      const member = yield* upsertBootstrapAdmin({
        userId: user.id,
        entraObjectId: Option.none(),
        name: user.name,
        email: user.email,
        addresses: [user.email.toLowerCase()],
        isAdmin: true,
        joinedAt: at,
      });

      if (Option.isSome(member)) {
        yield* bumpVersion;
      }

      return member;
    });

    const setAdmin = Effect.fnUntraced(function* (userId: UserId, admin: boolean) {
      yield* lockOrganization;

      const member = yield* findCurrentMember(userId);

      if (Option.isNone(member)) {
        return "not_a_member" as const;
      }

      if (!admin && member.value.isAdmin && (yield* countAdmins(undefined)).admins <= 1) {
        return "last_admin" as const;
      }

      yield* updateAdmin({ userId, admin });

      return "saved" as const;
    });

    return OrganizationStore.of({
      load: load.pipe(
        sql.withTransaction,
        Effect.orDie,
        Effect.withSpan("OrganizationRepository.load"),
      ),
      savePolicy: (policy, expectedVersion) =>
        updatePolicy({ policy, expectedVersion }).pipe(
          Effect.map((updated) => (Option.isSome(updated) ? "saved" : "stale")),
          Effect.orDie,
          Effect.withSpan("OrganizationRepository.savePolicy"),
        ),
      saveConnection: (connection: StoredConnection) =>
        updateConnection(connection).pipe(
          Effect.orDie,
          Effect.withSpan("OrganizationRepository.saveConnection"),
        ),
      applyDirectory: (diff, at) =>
        applyDirectory(diff, at).pipe(
          sql.withTransaction,
          Effect.orDie,
          Effect.withSpan("OrganizationRepository.applyDirectory"),
        ),
      addBootstrapAdmin: (user, at) =>
        addBootstrapAdmin(user, at).pipe(
          sql.withTransaction,
          Effect.orDie,
          Effect.withSpan("OrganizationRepository.addBootstrapAdmin"),
        ),
      setAdmin: (userId, admin) =>
        setAdmin(userId, admin).pipe(
          sql.withTransaction,
          Effect.orDie,
          Effect.withSpan("OrganizationRepository.setAdmin"),
        ),
      createConsentRequest: (request: ConsentRequest) =>
        insertConsentRequest(request).pipe(
          Effect.orDie,
          Effect.withSpan("OrganizationRepository.createConsentRequest"),
        ),
      consumeConsentRequest: (stateHash, now) =>
        consumeConsentRequest({ stateHash, now }).pipe(
          Effect.map(Option.map((row) => row.requestedBy)),
          Effect.orDie,
          Effect.withSpan("OrganizationRepository.consumeConsentRequest"),
        ),
    });
  }),
);

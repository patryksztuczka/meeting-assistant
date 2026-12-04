import { Schema } from "effect";

import { UserId } from "../identity/user.ts";

export const BotPolicy = Schema.Literals(["all", "organized_by_me", "none"]);

export type BotPolicy = typeof BotPolicy.Type;

const namesTheOwner = Schema.makeFilter<string>(
  (template) =>
    template.includes("{Owner}") ||
    'Put {Owner} where the Owner\'s name goes, such as "{Owner} Notetaker".',
);

export const NotetakerNameTemplate = Schema.Trimmed.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(64),
  namesTheOwner,
);

export const LobbyTimeoutMinutes = Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 120 }));

export const AloneLimitMinutes = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 }));

export const RecordLimitMinutes = Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 480 }));

export const RetentionDays = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3650 }));

export class OrganizationPolicy extends Schema.Class<
  OrganizationPolicy,
  { readonly brand: unique symbol }
>("OrganizationPolicy")({
  defaultBotPolicy: BotPolicy,
  notetakerNameTemplate: NotetakerNameTemplate,
  lobbyTimeoutMinutes: LobbyTimeoutMinutes,
  aloneLimitMinutes: AloneLimitMinutes,
  recordLimitMinutes: RecordLimitMinutes,
  retentionDays: RetentionDays,
}) {}

export const OrganizationPolicyChange = Schema.Struct({
  defaultBotPolicy: Schema.optionalKey(BotPolicy),
  notetakerNameTemplate: Schema.optionalKey(NotetakerNameTemplate),
  lobbyTimeoutMinutes: Schema.optionalKey(LobbyTimeoutMinutes),
  aloneLimitMinutes: Schema.optionalKey(AloneLimitMinutes),
  recordLimitMinutes: Schema.optionalKey(RecordLimitMinutes),
  retentionDays: Schema.optionalKey(RetentionDays),
});

export type OrganizationPolicyChange = typeof OrganizationPolicyChange.Type;

export class ConnectionLink extends Schema.Class<ConnectionLink, { readonly brand: unique symbol }>(
  "ConnectionLink",
)({
  consentUrl: Schema.String,
  expiresAt: Schema.DateTimeUtcFromString,
  connectedSince: Schema.NullOr(Schema.DateTimeUtcFromString),
}) {}

export class Member extends Schema.Class<Member, { readonly brand: unique symbol }>("Member")({
  userId: UserId,
  name: Schema.String,
  email: Schema.String,
  admin: Schema.Boolean,
}) {}

export const MemberRoleChange = Schema.Struct({ userId: UserId, admin: Schema.Boolean });

export type MemberRoleChange = typeof MemberRoleChange.Type;

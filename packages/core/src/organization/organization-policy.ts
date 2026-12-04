import { OrganizationPolicy } from "@meeting-assistant/domain/organization/organization";
import type { OrganizationPolicyChange } from "@meeting-assistant/domain/organization/organization";
import { Duration, Schema } from "effect";

export class LeaveRules extends Schema.Class<LeaveRules, { readonly brand: unique symbol }>(
  "LeaveRules",
)({
  aloneLimit: Schema.DurationFromMillis,
  recordLimit: Schema.DurationFromMillis,
}) {}

export const defaultOrganizationPolicy = new OrganizationPolicy({
  defaultBotPolicy: "all",
  notetakerNameTemplate: "{Owner} Notetaker",
  lobbyTimeoutMinutes: 30,
  aloneLimitMinutes: 2,
  recordLimitMinutes: 240,
  retentionDays: 90,
});

export const changePolicy = (
  current: OrganizationPolicy,
  change: OrganizationPolicyChange,
): OrganizationPolicy =>
  new OrganizationPolicy({
    defaultBotPolicy: change.defaultBotPolicy ?? current.defaultBotPolicy,
    notetakerNameTemplate: change.notetakerNameTemplate ?? current.notetakerNameTemplate,
    lobbyTimeoutMinutes: change.lobbyTimeoutMinutes ?? current.lobbyTimeoutMinutes,
    aloneLimitMinutes: change.aloneLimitMinutes ?? current.aloneLimitMinutes,
    recordLimitMinutes: change.recordLimitMinutes ?? current.recordLimitMinutes,
    retentionDays: change.retentionDays ?? current.retentionDays,
  });

export const samePolicy = Schema.toEquivalence(OrganizationPolicy);

export const lobbyTimeoutOf = (policy: OrganizationPolicy): Duration.Duration =>
  Duration.minutes(policy.lobbyTimeoutMinutes);

export const retentionPeriodOf = (policy: OrganizationPolicy): Duration.Duration =>
  Duration.days(policy.retentionDays);

export const leaveRulesOf = (policy: OrganizationPolicy): LeaveRules =>
  new LeaveRules({
    aloneLimit: Duration.minutes(policy.aloneLimitMinutes),
    recordLimit: Duration.minutes(policy.recordLimitMinutes),
  });

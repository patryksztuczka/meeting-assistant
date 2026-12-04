import { OrganizationPolicy } from "@meeting-assistant/domain/organization/organization";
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
  retentionDays: 365,
});

export const lobbyTimeoutOf = (policy: OrganizationPolicy): Duration.Duration =>
  Duration.minutes(policy.lobbyTimeoutMinutes);

export const leaveRulesOf = (policy: OrganizationPolicy): LeaveRules =>
  new LeaveRules({
    aloneLimit: Duration.minutes(policy.aloneLimitMinutes),
    recordLimit: Duration.minutes(policy.recordLimitMinutes),
  });

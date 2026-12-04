import { Duration, Schema } from "effect";

export class LeaveRules extends Schema.Class<LeaveRules, { readonly brand: unique symbol }>(
  "LeaveRules",
)({
  aloneLimit: Schema.DurationFromMillis,
  recordLimit: Schema.DurationFromMillis,
}) {}

export class OrganizationPolicy extends Schema.Class<
  OrganizationPolicy,
  { readonly brand: unique symbol }
>("OrganizationPolicy")({
  notetakerNameTemplate: Schema.NonEmptyString,
  lobbyTimeout: Schema.DurationFromMillis,
  leaveRules: LeaveRules,
}) {}

export const defaultOrganizationPolicy = new OrganizationPolicy({
  notetakerNameTemplate: "{Owner} Notetaker",
  lobbyTimeout: Duration.minutes(30),
  leaveRules: new LeaveRules({
    aloneLimit: Duration.minutes(2),
    recordLimit: Duration.hours(4),
  }),
});

import { Schema } from "effect";

import { CalendarSyncStatus } from "../calendar/calendar-sync-status.ts";
import { UserId } from "../identity/user.ts";
import { BotPolicy } from "../organization/organization.ts";

export const BotPolicyChoice = Schema.Literals([...BotPolicy.literals, "organization_default"]);

export type BotPolicyChoice = typeof BotPolicyChoice.Type;

export class MemberOverview extends Schema.Class<MemberOverview, { readonly brand: unique symbol }>(
  "MemberOverview",
)({
  userId: UserId,
  name: Schema.String,
  email: Schema.String,
  admin: Schema.Boolean,
  botPolicy: BotPolicy,
  botPolicyChosen: Schema.Boolean,
  calendar: CalendarSyncStatus,
}) {}

export class MyBotPolicy extends Schema.Class<MyBotPolicy, { readonly brand: unique symbol }>(
  "MyBotPolicy",
)({
  botPolicy: BotPolicy,
  chosen: BotPolicyChoice,
}) {}

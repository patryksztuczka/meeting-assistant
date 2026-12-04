import { defineContract, toHttpApiGroup, toToolkit } from "@meeting-assistant/capability";
import { Schema } from "effect";
import { OpenApi } from "effect/http-api";

import { HttpAuthentication } from "../identity/authentication.ts";
import { NotAMemberError, NotAnAdminError } from "../organization/organization.errors.ts";
import { BotPolicyChoice, MemberOverview, MyBotPolicy } from "./members.ts";

export const ListMembers = defineContract("listMembers", {
  title: "List Members",
  description:
    "List every Member of the Organization: name, email, whether they are an Admin, the Bot Policy that applies to them and whether they chose it, and whether their calendar is being read, with a sentence when it is not. Members come from the Microsoft directory; someone added there appears after the next Directory sync. Fails with NotAnAdminError when the signed-in User is not an Admin.",
  input: Schema.Struct({}),
  output: Schema.Struct({ members: Schema.Array(MemberOverview) }),
  failure: NotAnAdminError,
  annotations: { readOnly: true, idempotent: true },
  http: { method: "GET", path: "/" },
});

export const SetMyBotPolicy = defineContract("setMyBotPolicy", {
  title: "Choose which Meetings get a Notetaker",
  description:
    "Choose the signed-in Member's Bot Policy: all sends a Notetaker to every Meeting they own, organized_by_me only to Meetings they organize, none to no Meeting; organization_default follows the Organization's Default Bot Policy. Meetings in the next 14 days are replanned before this returns. Returns the Bot Policy that now applies and the choice. Fails with NotAMemberError when the signed-in User is not a Member.",
  input: Schema.Struct({ botPolicy: BotPolicyChoice }),
  output: MyBotPolicy,
  failure: NotAMemberError,
  annotations: { idempotent: true },
  http: { method: "PUT", path: "/me/bot-policy" },
});

export const MembersContracts = [ListMembers, SetMyBotPolicy] as const;

export class MembersHttpApi extends toHttpApiGroup("members", MembersContracts)
  .middleware(HttpAuthentication)
  .prefix("/api/members")
  .annotateMerge(OpenApi.annotations({ title: "Members" })) {}

export const MembersToolkit = toToolkit(MembersContracts);

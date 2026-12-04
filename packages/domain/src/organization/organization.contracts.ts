import { defineContract, toHttpApiGroup, toToolkit } from "@meeting-assistant/capability";
import { Schema } from "effect";
import { OpenApi } from "effect/http-api";

import { HttpAuthentication } from "../identity/authentication.ts";
import {
  LastAdminError,
  MemberNotFoundError,
  NotAMemberError,
  NotAnAdminError,
} from "./organization.errors.ts";
import {
  ConnectionLink,
  Member,
  MemberRoleChange,
  OrganizationPolicy,
  OrganizationPolicyChange,
} from "./organization.ts";

export const ConnectMicrosoftTenant = defineContract("connectMicrosoftTenant", {
  title: "Connect Microsoft 365",
  description:
    "Start the Connection that lets Notetakers read the Organization's directory and every Member's calendar. Returns a Microsoft Admin Consent link that works once, for one hour, and whether a Connection already exists. Give the link to the Admin; if they are not a Microsoft global administrator, they can forward it to one. Once approved, Members appear within a few minutes; call listMembers to check. Fails with NotAnAdminError when the signed-in User is not an Admin.",
  input: Schema.Struct({}),
  output: ConnectionLink,
  failure: NotAnAdminError,
  annotations: { openWorld: true },
  http: { method: "POST", path: "/connection" },
});

export const GetOrgPolicy = defineContract("getOrgPolicy", {
  title: "Get the Organization Policy",
  description:
    "Read the Organization Policy: the Default Bot Policy (all, organized_by_me or none), the Notetaker name template, the Lobby timeout, the Leave rules in minutes and the Retention period in days. Read it before changing it with setOrgPolicy. Fails with NotAMemberError when the signed-in User is not a Member.",
  input: Schema.Struct({}),
  output: OrganizationPolicy,
  failure: NotAMemberError,
  annotations: { readOnly: true, idempotent: true },
  http: { method: "GET", path: "/policy" },
});

export const SetOrgPolicy = defineContract("setOrgPolicy", {
  title: "Change the Organization Policy",
  description:
    'Change one or more rules of the Organization Policy; rules left out keep their value. The Notetaker name template must contain {Owner}, such as "{Owner} Notetaker". Changes apply to Meetings planned from now on, within five minutes. A shorter Retention period permanently deletes every Meeting, Recording and Transcript older than it at the next daily run, so confirm with the User first. Returns the whole policy. Fails with NotAnAdminError when the signed-in User is not an Admin.',
  input: OrganizationPolicyChange,
  output: OrganizationPolicy,
  failure: NotAnAdminError,
  annotations: { idempotent: true },
  http: { method: "PATCH", path: "/policy" },
});

export const SetMemberRole = defineContract("setMemberRole", {
  title: "Make a Member an Admin or take the role away",
  description:
    "Set whether a Member is an Admin: admin true makes them one, false takes the role away. Pass the Member's userId from listMembers. Returns the Member. Fails with NotAnAdminError when the signed-in User is not an Admin, MemberNotFoundError when the userId is not a current Member, and LastAdminError when it would leave the Organization without an Admin.",
  input: MemberRoleChange,
  output: Member,
  failure: Schema.Union([NotAnAdminError, MemberNotFoundError, LastAdminError]),
  annotations: { idempotent: true },
  http: { method: "PUT", path: "/members/:userId/role" },
});

export const OrganizationContracts = [
  ConnectMicrosoftTenant,
  GetOrgPolicy,
  SetOrgPolicy,
  SetMemberRole,
] as const;

export class OrganizationHttpApi extends toHttpApiGroup("organization", OrganizationContracts)
  .middleware(HttpAuthentication)
  .prefix("/api/organization")
  .annotateMerge(OpenApi.annotations({ title: "Organization" })) {}

export const OrganizationToolkit = toToolkit(OrganizationContracts);

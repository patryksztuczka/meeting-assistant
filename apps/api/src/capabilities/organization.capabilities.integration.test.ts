import { assert, layer } from "@effect/vitest";
import { MemberOverview, MyBotPolicy } from "@meeting-assistant/domain/meetings/members";
import {
  ConnectionLink,
  Member,
  OrganizationPolicy,
} from "@meeting-assistant/domain/organization/organization";
import { FakeMicrosoft365 } from "@meeting-assistant/microsoft-graph/testing";
import { Effect, Schema } from "effect";

import {
  alice,
  ApiTestLayer,
  bob,
  httpRequest,
  readJson,
  readToolErrorText,
  readToolResult,
  serveApi,
  toolCall,
} from "../testing/api-harness.ts";
import { RecordedSyncJobs } from "../testing/recorded-sync-jobs.ts";

const MemberList = Schema.Struct({ members: Schema.Array(MemberOverview) });

layer(ApiTestLayer)("Organization and Members through the api", (it) => {
  it.effect("makes the Bootstrap Admin an Admin at their first tool call", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      const policy = yield* readToolResult(
        OrganizationPolicy,
        yield* send(toolCall(alice, "getOrgPolicy", {})),
      );

      const { members } = yield* readToolResult(
        MemberList,
        yield* send(toolCall(alice, "listMembers", {})),
      );

      assert.strictEqual(policy.defaultBotPolicy, "all");
      assert.deepStrictEqual(
        members.map((member) => [member.userId, member.admin, member.botPolicy]),
        [[alice.id, true, "all"]],
      );
    }),
  );

  it.effect("refuses every Admin tool to someone who is not an Admin, on MCP and HTTP", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      const refusals = yield* Effect.forEach(
        [
          toolCall(bob, "connectMicrosoftTenant", {}),
          toolCall(bob, "setOrgPolicy", { lobbyTimeoutMinutes: 10 }),
          toolCall(bob, "listMembers", {}),
          toolCall(bob, "setMemberRole", { userId: alice.id, admin: false }),
        ],
        (request) => Effect.flatMap(send(request), readToolErrorText),
      );

      const overHttp = yield* send(httpRequest(bob, "GET", "/api/members"));

      assert.deepStrictEqual(refusals, [
        "Only an Admin can connect Microsoft 365. Ask an Admin of your Organization.",
        "Only an Admin can change the Organization Policy. Ask an Admin of your Organization.",
        "Only an Admin can list Members. Ask an Admin of your Organization.",
        "Only an Admin can make a Member an Admin or take the role away. Ask an Admin of your Organization.",
      ]);
      assert.strictEqual(overHttp.status, 403);
    }),
  );

  it.effect("changes the Organization Policy over HTTP and reads it back over MCP", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      const changed = yield* readJson(
        OrganizationPolicy,
        yield* send(
          httpRequest(alice, "PATCH", "/api/organization/policy", {
            notetakerNameTemplate: "{Owner} Notes",
            lobbyTimeoutMinutes: 15,
          }),
        ),
      );

      const read = yield* readToolResult(
        OrganizationPolicy,
        yield* send(toolCall(alice, "getOrgPolicy", {})),
      );

      assert.strictEqual(changed.notetakerNameTemplate, "{Owner} Notes");
      assert.strictEqual(read.lobbyTimeoutMinutes, 15);
    }),
  );

  it.effect("lets a Member choose a Bot Policy and go back to the Organization's", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      const chosen = yield* readToolResult(
        MyBotPolicy,
        yield* send(toolCall(alice, "setMyBotPolicy", { botPolicy: "organized_by_me" })),
      );

      const back = yield* readJson(
        MyBotPolicy,
        yield* send(
          httpRequest(alice, "PUT", "/api/members/me/bot-policy", {
            botPolicy: "organization_default",
          }),
        ),
      );

      assert.deepStrictEqual(
        [chosen.botPolicy, chosen.chosen],
        ["organized_by_me", "organized_by_me"],
      );
      assert.deepStrictEqual([back.botPolicy, back.chosen], ["all", "organization_default"]);
    }),
  );

  it.effect("connects Microsoft 365 through Admin Consent and asks for a Directory sync", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const microsoft = yield* FakeMicrosoft365;
      const jobs = yield* RecordedSyncJobs;

      yield* jobs.take;

      const link = yield* readToolResult(
        ConnectionLink,
        yield* send(toolCall(alice, "connectMicrosoftTenant", {})),
      );

      const callback = yield* microsoft.answerAdminConsent(link.consentUrl, "approve");
      const answered = yield* send(new Request(callback));
      const usedTwice = yield* send(new Request(callback));

      const again = yield* readToolResult(
        ConnectionLink,
        yield* send(toolCall(alice, "connectMicrosoftTenant", {})),
      );

      assert.isNull(link.connectedSince);
      assert.strictEqual(answered.status, 303);
      assert.strictEqual(answered.headers.get("location"), "/admin-consent?result=connected");
      assert.strictEqual(usedTwice.headers.get("location"), "/admin-consent?result=invalid");
      assert.deepStrictEqual(
        (yield* jobs.take).map((job) => job._tag),
        ["DirectorySyncRequested"],
      );
      assert.isNotNull(again.connectedSince);
    }),
  );

  it.effect("shows a refused Admin Consent on the result page", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;
      const microsoft = yield* FakeMicrosoft365;

      const link = yield* readToolResult(
        ConnectionLink,
        yield* send(toolCall(alice, "connectMicrosoftTenant", {})),
      );

      const callback = yield* microsoft.answerAdminConsent(link.consentUrl, "refuse");
      const answered = yield* send(new Request(callback));

      assert.strictEqual(answered.headers.get("location"), "/admin-consent?result=refused");
    }),
  );

  it.effect("refuses to take the role from the last Admin", () =>
    Effect.gen(function* () {
      const send = yield* serveApi;

      const lastAdmin = yield* send(
        httpRequest(alice, "PUT", `/api/organization/members/${alice.id}/role`, { admin: false }),
      );

      const member = yield* readToolResult(
        Member,
        yield* send(toolCall(alice, "setMemberRole", { userId: alice.id, admin: true })),
      );

      assert.strictEqual(lastAdmin.status, 409);
      assert.isTrue(member.admin);
    }),
  );
});

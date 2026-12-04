import { assert, describe, it } from "@effect/vitest";
import { Directory, EntraObjectId } from "@meeting-assistant/core/organization";
import { Duration, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";

import { GraphDirectory } from "./graph-directory.ts";
import { appLayer, graphError, ok, scriptedHttp } from "./scripted-http.ts";
import type { Answer } from "./scripted-http.ts";

const withDirectory = <A, E>(graph: ReadonlyArray<Answer>, body: Effect.Effect<A, E, Directory>) =>
  Effect.gen(function* () {
    const http = yield* scriptedHttp({ graph });

    const fiber = yield* Effect.forkChild(
      body.pipe(Effect.provide(GraphDirectory.layer.pipe(Layer.provide([appLayer, http.layer])))),
    );

    yield* TestClock.adjust(Duration.minutes(5));

    return { result: yield* Fiber.join(fiber), sent: yield* http.graphSent };
  });

const adele = {
  id: "59bb3898-0621-4414-ac61-74f9d7201355",
  displayName: "Adele Vance",
  mail: "AdeleV@Contoso.com",
  userPrincipalName: "AdeleV@contoso.onmicrosoft.com",
  proxyAddresses: [
    "SMTP:AdeleV@Contoso.com",
    "smtp:adele.vance@contoso.com",
    "SIP:adelev@contoso.com",
    "X500:/o=ExchangeLabs/ou=Exchange Administrative Group",
  ],
  userType: "Member",
  accountEnabled: true,
};

const guest = {
  id: "6e7b768e-07e2-4810-8459-485f84f8f204",
  displayName: "Gail Partner",
  mail: "gail@partner.example",
  userPrincipalName: "gail_partner.example#EXT#@contoso.onmicrosoft.com",
  proxyAddresses: ["SMTP:gail@partner.example"],
  userType: "Guest",
  accountEnabled: true,
};

const leaver = {
  id: "87d349ed-44d7-43e1-9a83-5f2406dee5bd",
  displayName: "Lee Leaver",
  mail: null,
  userPrincipalName: "LeeL@contoso.onmicrosoft.com",
  proxyAddresses: [],
  userType: "Member",
  accountEnabled: false,
};

const unknownType = {
  id: "8afc02cb-4d62-4dba-b536-9f6d73e9be26",
  displayName: null,
  mail: "Adams@Contoso.com",
  userPrincipalName: "Adams@Contoso.com",
  proxyAddresses: null,
  userType: null,
  accountEnabled: null,
};

describe("GraphDirectory.listPeople", () => {
  it.effect("lists every person on every page with what tells Members apart", () =>
    Effect.gen(function* () {
      const next =
        "https://graph.microsoft.com/v1.0/users?$select=id&$top=999&$skiptoken=RFNwdAIAAQAAAD8";

      const { result, sent } = yield* withDirectory(
        [
          ok({
            "@odata.context": "https://graph.microsoft.com/v1.0/$metadata#users",
            value: [adele, guest],
            "@odata.nextLink": next,
          }),
          ok({ value: [leaver, unknownType] }),
        ],
        Directory.use((directory) => directory.listPeople),
      );

      assert.deepStrictEqual(result, [
        {
          objectId: EntraObjectId.make(adele.id),
          name: "Adele Vance",
          email: "AdeleV@Contoso.com",
          addresses: [
            "adelev@contoso.com",
            "adelev@contoso.onmicrosoft.com",
            "adele.vance@contoso.com",
          ],
          kind: "member",
          enabled: true,
        },
        {
          objectId: EntraObjectId.make(guest.id),
          name: "Gail Partner",
          email: "gail@partner.example",
          addresses: ["gail@partner.example", "gail_partner.example#ext#@contoso.onmicrosoft.com"],
          kind: "guest",
          enabled: true,
        },
        {
          objectId: EntraObjectId.make(leaver.id),
          name: "Lee Leaver",
          email: "LeeL@contoso.onmicrosoft.com",
          addresses: ["leel@contoso.onmicrosoft.com"],
          kind: "member",
          enabled: false,
        },
        {
          objectId: EntraObjectId.make(unknownType.id),
          name: "Adams@Contoso.com",
          email: "Adams@Contoso.com",
          addresses: ["adams@contoso.com"],
          kind: "guest",
          enabled: false,
        },
      ]);
      const first = sent[0]?.url;
      assert.strictEqual(first?.pathname, "/v1.0/users");
      assert.strictEqual(
        first?.searchParams.get("$select"),
        "id,displayName,mail,userPrincipalName,proxyAddresses,userType,accountEnabled",
      );
      assert.strictEqual(first?.searchParams.get("$top"), "999");
      assert.strictEqual(sent[1]?.url.href, next);
    }),
  );

  it.effect("fails as a whole when a page cannot be read, so nobody leaves by accident", () =>
    Effect.gen(function* () {
      const { result } = yield* withDirectory(
        [
          ok({ value: [adele], "@odata.nextLink": "https://graph.microsoft.com/v1.0/users?p=2" }),
          graphError(403, "Authorization_RequestDenied"),
        ],
        Directory.use((directory) => Effect.flip(directory.listPeople)),
      );

      assert.strictEqual(result._tag, "DirectoryUnavailableError");
    }),
  );
});

import {
  Directory,
  DirectoryUnavailableError,
  EntraObjectId,
} from "@meeting-assistant/core/organization";
import type { DirectoryPerson } from "@meeting-assistant/core/organization";
import { Effect, Layer, Option, Schema } from "effect";
import { HttpClientRequest } from "effect/http";

import { GraphClient, graphUrl } from "./graph-client.ts";
import { decodeReply } from "./graph-http.ts";

const SELECTED = [
  "id",
  "displayName",
  "mail",
  "userPrincipalName",
  "proxyAddresses",
  "userType",
  "accountEnabled",
];

const PAGE_SIZE = "999";

const SMTP_PREFIX = /^smtp:/i;

const Text = Schema.optional(Schema.NullOr(Schema.String));

const GraphUser = Schema.Struct({
  id: EntraObjectId,
  displayName: Text,
  mail: Text,
  userPrincipalName: Schema.String,
  proxyAddresses: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  userType: Text,
  accountEnabled: Schema.optional(Schema.NullOr(Schema.Boolean)),
});

type GraphUser = typeof GraphUser.Type;

const present = (value: string | null | undefined) =>
  Option.filter(Option.fromNullishOr(value?.trim()), (text) => text.length > 0);

const directoryPersonOf = (user: GraphUser): DirectoryPerson => {
  const email = Option.getOrElse(present(user.mail), () => user.userPrincipalName);

  const smtpAddresses = (user.proxyAddresses ?? []).flatMap((proxy) =>
    SMTP_PREFIX.test(proxy) ? [proxy.replace(SMTP_PREFIX, "")] : [],
  );

  const addresses = [email, user.userPrincipalName, ...smtpAddresses].map((address) =>
    address.trim().toLowerCase(),
  );

  return {
    objectId: user.id,
    name: Option.getOrElse(present(user.displayName), () => email),
    email,
    addresses: [...new Set(addresses)],
    kind: user.userType === "Member" ? "member" : "guest",
    enabled: user.accountEnabled === true,
  };
};

const layer = Layer.effect(
  Directory,
  Effect.gen(function* () {
    const graph = yield* GraphClient;
    const url = graphUrl("users", { $select: SELECTED.join(","), $top: PAGE_SIZE });

    const listPeople = graph.list(HttpClientRequest.get(url)).pipe(
      Effect.map(({ items }) => items),
      decodeReply(Schema.Array(GraphUser), url),
      Effect.map((users) => users.map(directoryPersonOf)),
      Effect.mapError((cause) => new DirectoryUnavailableError({ cause })),
      Effect.withSpan("GraphDirectory.listPeople"),
    );

    return Directory.of({ listPeople });
  }),
).pipe(Layer.provide(GraphClient.layer));

export const GraphDirectory = { layer };

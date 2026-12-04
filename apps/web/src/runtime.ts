import { ApiOrigin } from "@meeting-assistant/client-runtime/api-origin";
import { clientLayer } from "@meeting-assistant/client-runtime/atom-runtime";
import type { ClientLayer } from "@meeting-assistant/client-runtime/atom-runtime";
import {
  McpClientDirectoryHttpLayer,
  SignInMethodsHttpClientLayer,
} from "@meeting-assistant/client-runtime/identity";
import { TodosHttpClientLayer } from "@meeting-assistant/client-runtime/todos";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { Atom } from "effect/reactivity";

const WebClientLayer: ClientLayer = Layer.mergeAll(
  TodosHttpClientLayer,
  SignInMethodsHttpClientLayer,
  McpClientDirectoryHttpLayer,
).pipe(
  Layer.provide(ApiOrigin.layer(globalThis.location.origin)),
  Layer.provide(FetchHttpClient.layer),
);

export const clientAtoms = [Atom.initialValue(clientLayer, WebClientLayer)];

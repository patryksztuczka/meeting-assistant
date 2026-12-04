import { Context, Effect, Layer, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { decodeReply, replyBody, resilient, transportFailure } from "./graph-http.ts";
import { GraphToken } from "./graph-token.ts";
import type { GraphRequestError, GraphResponseError } from "./graph.errors.ts";

const GRAPH_ORIGIN = "https://graph.microsoft.com/v1.0/";

export const graphUrl = (path: string, params: Readonly<Record<string, string>> = {}): string => {
  const url = new URL(path, GRAPH_ORIGIN);

  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

  return url.href;
};

const GraphPage = Schema.Struct({
  value: Schema.Array(Schema.Unknown),
  "@odata.nextLink": Schema.optional(Schema.String),
  "@odata.deltaLink": Schema.optional(Schema.String),
});

export interface GraphListing {
  readonly items: ReadonlyArray<unknown>;
  readonly deltaLink: Option.Option<string>;
}

export type GraphError = GraphRequestError | GraphResponseError;

export interface GraphClientApi {
  readonly send: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<unknown, GraphError>;
  readonly list: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<GraphListing, GraphError>;
}

export class GraphClient extends Context.Service<GraphClient, GraphClientApi>()(
  "meeting-assistant/microsoft-graph/GraphClient",
  {
    make: Effect.gen(function* () {
      const token = yield* GraphToken;

      const client = resilient(
        (yield* HttpClient.HttpClient).pipe(
          HttpClient.mapRequestEffect((request) =>
            Effect.map(token.current, (accessToken) =>
              HttpClientRequest.bearerToken(request, accessToken),
            ),
          ),
        ),
      );

      const send = Effect.fn("GraphClient.send")(function* (
        request: HttpClientRequest.HttpClientRequest,
      ) {
        const target = `${request.method} ${request.url}`;

        const response = yield* client.execute(HttpClientRequest.acceptJson(request)).pipe(
          Effect.catchTags({
            HttpClientError: (cause) => Effect.fail(transportFailure(target)(cause)),
            TimeoutError: (cause) => Effect.fail(transportFailure(target)(cause)),
          }),
        );

        if (response.status === 401 || response.status === 403) yield* token.forget;

        return yield* replyBody(target, response);
      });

      const list = Effect.fn("GraphClient.list")(function* (
        request: HttpClientRequest.HttpClientRequest,
      ) {
        const items: Array<unknown> = [];
        let next = Option.some(request);

        while (Option.isSome(next)) {
          const page = yield* send(next.value).pipe(
            decodeReply(GraphPage, `${request.method} ${request.url}`),
          );

          items.push(...page.value);
          const nextLink = page["@odata.nextLink"];

          if (nextLink === undefined) {
            return { items, deltaLink: Option.fromNullishOr(page["@odata.deltaLink"]) };
          }

          next = Option.some(HttpClientRequest.get(nextLink, { headers: request.headers }));
        }

        return { items, deltaLink: Option.none() };
      });

      return { send, list };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(GraphToken.layer));
}

import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
  SynchronizedRef,
} from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { decodeReply, replyBody, resilient, transportFailure } from "./graph-http.ts";
import type { GraphRequestError, GraphResponseError } from "./graph.errors.ts";
import { MicrosoftApp } from "./microsoft-app.ts";

export const GRAPH_DEFAULT_SCOPE = "https://graph.microsoft.com/.default";

const RENEW_BEFORE_EXPIRY = Duration.minutes(5);

const TokenGrant = Schema.Struct({
  access_token: Schema.NonEmptyString,
  expires_in: Schema.Union([Schema.Finite, Schema.FiniteFromString]),
});

interface IssuedToken {
  readonly accessToken: Redacted.Redacted<string>;
  readonly renewAt: DateTime.Utc;
}

type TokenError = GraphRequestError | GraphResponseError;

export interface GraphTokenApi {
  readonly current: Effect.Effect<Redacted.Redacted<string>, TokenError>;
  readonly refresh: Effect.Effect<Redacted.Redacted<string>, TokenError>;
  readonly forget: Effect.Effect<void>;
}

const target = "token";

export class GraphToken extends Context.Service<GraphToken, GraphTokenApi>()(
  "meeting-assistant/microsoft-graph/GraphToken",
  {
    make: Effect.gen(function* () {
      const app = yield* MicrosoftApp;
      const client = resilient(yield* HttpClient.HttpClient);
      const cache = yield* SynchronizedRef.make(Option.none<IssuedToken>());

      const endpoint = `https://login.microsoftonline.com/${encodeURIComponent(app.tenantId)}/oauth2/v2.0/token`;

      const issue = Effect.gen(function* () {
        const request = HttpClientRequest.post(endpoint).pipe(
          HttpClientRequest.acceptJson,
          HttpClientRequest.bodyUrlParams({
            client_id: app.clientId,
            client_secret: Redacted.value(app.clientSecret),
            scope: GRAPH_DEFAULT_SCOPE,
            grant_type: "client_credentials",
          }),
        );

        const response = yield* client
          .execute(request)
          .pipe(Effect.mapError(transportFailure(target)));

        const grant = yield* replyBody(target, response).pipe(decodeReply(TokenGrant, target));

        const issuedAt = yield* DateTime.now;

        const renewAt = DateTime.subtractDuration(
          DateTime.addDuration(issuedAt, Duration.seconds(grant.expires_in)),
          RENEW_BEFORE_EXPIRY,
        );

        return { accessToken: Redacted.make(grant.access_token), renewAt };
      });

      const replace = (token: IssuedToken) => [token.accessToken, Option.some(token)] as const;

      const current = SynchronizedRef.modifyEffect(cache, (cached) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;

          if (Option.isSome(cached) && DateTime.isLessThan(now, cached.value.renewAt)) {
            return [cached.value.accessToken, cached] as const;
          }

          return replace(yield* issue);
        }),
      ).pipe(Effect.withSpan("GraphToken.current"));

      const refresh = SynchronizedRef.modifyEffect(cache, () => Effect.map(issue, replace)).pipe(
        Effect.withSpan("GraphToken.refresh"),
      );

      const forget = SynchronizedRef.set(cache, Option.none());

      return { current, refresh, forget };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make);
}

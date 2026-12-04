import { Effect, Layer, Option, Predicate, Redacted, Ref } from "effect";
import { Base64Url } from "effect/encoding";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import type { HttpClientRequest } from "effect/http";

import { MicrosoftApp } from "./microsoft-app.ts";

export const tenantId = "8e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b";

export const settings = {
  tenantId,
  clientId: "5f4e3d2c-1b0a-4c9d-8e7f-6a5b4c3d2e1f",
  clientSecret: Redacted.make("client-secret-value"),
  appOrigin: new URL("https://notes.example.com"),
  notificationOrigin: Option.some(new URL("https://hooks.example.com")),
};

export const appLayer = MicrosoftApp.layer(settings);

export const fakeJwt = (claims: Readonly<Record<string, string | ReadonlyArray<string>>>) =>
  [
    Base64Url.encode(JSON.stringify({ typ: "JWT", alg: "RS256" })),
    Base64Url.encode(JSON.stringify(claims)),
    "signature",
  ].join(".");

export const grantedRoles = ["Calendars.Read", "User.Read.All"];

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<JsonValue>
  | { readonly [key: string]: JsonValue };

export interface Reply {
  readonly status: number;
  readonly json?: JsonValue;
  readonly headers?: Readonly<Record<string, string>>;
}

export type Answer = Reply | "network";

export const ok = (json: JsonValue): Reply => ({ status: 200, json });

export const graphError = (
  status: number,
  code: string,
  headers?: Readonly<Record<string, string>>,
): Reply =>
  headers === undefined
    ? { status, json: { error: { code, message: code } } }
    : { status, json: { error: { code, message: code } }, headers };

export const tokenReply = (
  accessToken = fakeJwt({ tid: tenantId, roles: grantedRoles }),
  expiresIn = 3599,
): Reply =>
  ok({
    token_type: "Bearer",
    expires_in: expiresIn,
    ext_expires_in: expiresIn,
    access_token: accessToken,
  });

export interface Sent {
  readonly method: string;
  readonly url: URL;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const bodyOf = (request: HttpClientRequest.HttpClientRequest): string =>
  Predicate.isTagged(request.body, "Uint8Array") ? new TextDecoder().decode(request.body.body) : "";

const respond = (request: HttpClientRequest.HttpClientRequest, answer: Answer) =>
  answer === "network"
    ? Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, description: "refused" }),
        }),
      )
    : Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(answer.json === undefined ? null : JSON.stringify(answer.json), {
            status: answer.status,
            headers: { "content-type": "application/json", ...answer.headers },
          }),
        ),
      );

export const scriptedHttp = (script: {
  readonly graph?: ReadonlyArray<Answer>;
  readonly token?: ReadonlyArray<Answer>;
}) =>
  Effect.gen(function* () {
    const graphSent = yield* Ref.make<ReadonlyArray<Sent>>([]);
    const tokenSent = yield* Ref.make<ReadonlyArray<Sent>>([]);
    const graphLeft = yield* Ref.make(script.graph ?? []);
    const tokenLeft = yield* Ref.make(script.token ?? []);

    const client = HttpClient.make((request, url) =>
      Effect.gen(function* () {
        const sent = {
          method: request.method,
          url,
          headers: request.headers,
          body: bodyOf(request),
        };

        const isToken = url.hostname === "login.microsoftonline.com";
        yield* Ref.update(isToken ? tokenSent : graphSent, (all) => [...all, sent]);
        const left = isToken ? tokenLeft : graphLeft;
        const [next, ...rest] = yield* Ref.get(left);
        yield* Ref.set(left, rest);

        const fallback = isToken ? tokenReply() : graphError(599, "unscripted");

        return yield* respond(request, next ?? fallback);
      }),
    );

    return {
      layer: Layer.succeed(HttpClient.HttpClient, client),
      graphSent: Ref.get(graphSent),
      tokenSent: Ref.get(tokenSent),
    };
  });

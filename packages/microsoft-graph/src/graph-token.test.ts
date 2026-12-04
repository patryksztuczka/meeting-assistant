import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Layer, Predicate, Redacted } from "effect";
import { TestClock } from "effect/testing";

import { GraphToken } from "./graph-token.ts";
import { appLayer, scriptedHttp, settings, tokenReply } from "./scripted-http.ts";
import type { Answer } from "./scripted-http.ts";

const withToken = <A, E>(token: ReadonlyArray<Answer>, body: Effect.Effect<A, E, GraphToken>) =>
  Effect.gen(function* () {
    const http = yield* scriptedHttp({ token });

    const result = yield* body.pipe(
      Effect.provide(GraphToken.layer.pipe(Layer.provide([appLayer, http.layer]))),
    );

    return { result, sent: yield* http.tokenSent };
  });

describe("GraphToken", () => {
  it.effect("asks the configured tenant for an app-only Graph token", () =>
    Effect.gen(function* () {
      const { result, sent } = yield* withToken(
        [tokenReply("first-token")],
        GraphToken.use((token) => token.current),
      );

      assert.strictEqual(Redacted.value(result), "first-token");
      assert.strictEqual(sent.length, 1);
      const [request] = sent;
      assert.strictEqual(request?.method, "POST");
      assert.strictEqual(
        request?.url.href,
        `https://login.microsoftonline.com/${settings.tenantId}/oauth2/v2.0/token`,
      );
      const form = new URLSearchParams(request?.body);
      assert.deepStrictEqual(Object.fromEntries(form), {
        client_id: settings.clientId,
        client_secret: "client-secret-value",
        scope: "https://graph.microsoft.com/.default",
        grant_type: "client_credentials",
      });
    }),
  );

  it.effect("reuses the token until five minutes before it expires", () =>
    Effect.gen(function* () {
      const { result, sent } = yield* withToken(
        [tokenReply("first-token", 3600), tokenReply("second-token", 3600)],
        Effect.gen(function* () {
          const token = yield* GraphToken;
          const first = yield* token.current;
          yield* TestClock.adjust(Duration.minutes(54));
          const stillFirst = yield* token.current;
          yield* TestClock.adjust(Duration.minutes(1));
          const second = yield* token.current;

          return [first, stillFirst, second].map(Redacted.value);
        }),
      );

      assert.deepStrictEqual(result, ["first-token", "first-token", "second-token"]);
      assert.strictEqual(sent.length, 2);
    }),
  );

  it.effect("asks once when many requests need a token at the same time", () =>
    Effect.gen(function* () {
      const { result, sent } = yield* withToken(
        [tokenReply("only-token")],
        Effect.gen(function* () {
          const token = yield* GraphToken;

          return yield* Effect.all(
            Array.from({ length: 5 }, () => token.current),
            {
              concurrency: 5,
            },
          );
        }),
      );

      assert.deepStrictEqual(result.map(Redacted.value), Array(5).fill("only-token"));
      assert.strictEqual(sent.length, 1);
    }),
  );

  it.effect("fetches a new token after a refresh and keeps it", () =>
    Effect.gen(function* () {
      const { result, sent } = yield* withToken(
        [tokenReply("old-token"), tokenReply("new-token")],
        Effect.gen(function* () {
          const token = yield* GraphToken;
          yield* token.current;
          const refreshed = yield* token.refresh;
          const current = yield* token.current;

          return [refreshed, current].map(Redacted.value);
        }),
      );

      assert.deepStrictEqual(result, ["new-token", "new-token"]);
      assert.strictEqual(sent.length, 2);
    }),
  );

  it.effect("fails without retrying when Entra refuses the app's credentials", () =>
    Effect.gen(function* () {
      const { result, sent } = yield* withToken(
        [{ status: 401, json: { error: "invalid_client", error_description: "AADSTS7000215" } }],
        GraphToken.use((token) => token.current).pipe(Effect.flip),
      );

      assert.deepStrictEqual(
        Predicate.isTagged(result, "GraphRequestError")
          ? [result.status, result.code, result.retryable]
          : result._tag,
        [401, "invalid_client", false],
      );
      assert.strictEqual(sent.length, 1);
    }),
  );
});

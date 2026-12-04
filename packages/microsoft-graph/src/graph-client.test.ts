import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Fiber, Layer, Option, Predicate } from "effect";
import { HttpClientRequest } from "effect/http";
import { TestClock } from "effect/testing";

import { GraphClient, graphUrl } from "./graph-client.ts";
import { appLayer, graphError, ok, scriptedHttp, tokenReply } from "./scripted-http.ts";
import type { Answer } from "./scripted-http.ts";

const withClient = <A, E>(
  script: { readonly graph?: ReadonlyArray<Answer>; readonly token?: ReadonlyArray<Answer> },
  body: Effect.Effect<A, E, GraphClient>,
) =>
  Effect.gen(function* () {
    const http = yield* scriptedHttp(script);

    const result = yield* body.pipe(
      Effect.provide(GraphClient.layer.pipe(Layer.provide([appLayer, http.layer]))),
    );

    return { result, graphSent: yield* http.graphSent, tokenSent: yield* http.tokenSent };
  });

const usersRequest = HttpClientRequest.get(graphUrl("users", { $top: "2" }));

describe("GraphClient", () => {
  it.effect("sends the app's token to Graph", () =>
    Effect.gen(function* () {
      const { result, graphSent } = yield* withClient(
        { token: [tokenReply("graph-token")], graph: [ok({ id: "x" })] },
        GraphClient.use((graph) => graph.send(usersRequest)),
      );

      assert.deepStrictEqual(result, { id: "x" });
      assert.strictEqual(graphSent[0]?.headers["authorization"], "Bearer graph-token");
      assert.strictEqual(graphSent[0]?.url.href, "https://graph.microsoft.com/v1.0/users?%24top=2");
    }),
  );

  it.effect("follows @odata.nextLink until the last page", () =>
    Effect.gen(function* () {
      const next = "https://graph.microsoft.com/v1.0/users?$top=2&$skiptoken=X%27page2%27";

      const { result, graphSent } = yield* withClient(
        {
          graph: [
            ok({ value: [{ id: "a" }, { id: "b" }], "@odata.nextLink": next }),
            ok({ value: [{ id: "c" }] }),
          ],
        },
        GraphClient.use((graph) =>
          graph.list(HttpClientRequest.setHeader(usersRequest, "Prefer", "odata.maxpagesize=2")),
        ),
      );

      assert.deepStrictEqual(result.items, [{ id: "a" }, { id: "b" }, { id: "c" }]);
      assert.isTrue(Option.isNone(result.deltaLink));
      assert.strictEqual(graphSent[1]?.url.href, next);
      assert.strictEqual(graphSent[1]?.headers["prefer"], "odata.maxpagesize=2");
    }),
  );

  it.effect("returns the @odata.deltaLink of the last page", () =>
    Effect.gen(function* () {
      const deltaLink = "https://graph.microsoft.com/v1.0/me/calendarView/delta?$deltatoken=abc";

      const { result } = yield* withClient(
        { graph: [ok({ value: [], "@odata.deltaLink": deltaLink })] },
        GraphClient.use((graph) => graph.list(usersRequest)),
      );

      assert.deepStrictEqual(result.deltaLink, Option.some(deltaLink));
    }),
  );

  it.effect("waits as long as Retry-After says before asking again after a 429", () =>
    Effect.gen(function* () {
      const { result, graphSent } = yield* withClient(
        {
          graph: [graphError(429, "TooManyRequests", { "Retry-After": "10" }), ok({ id: "x" })],
        },
        Effect.gen(function* () {
          const graph = yield* GraphClient;
          const fiber = yield* Effect.forkChild(graph.send(usersRequest));
          yield* TestClock.adjust(Duration.seconds(9));
          const early = fiber.pollUnsafe();
          yield* TestClock.adjust(Duration.seconds(1));
          const value = yield* Fiber.join(fiber);

          return { early, value };
        }),
      );

      assert.isUndefined(result.early);
      assert.deepStrictEqual(result.value, { id: "x" });
      assert.strictEqual(graphSent.length, 2);
    }),
  );

  it.effect("retries a 503 and a dropped connection", () =>
    Effect.gen(function* () {
      const { result, graphSent } = yield* withClient(
        { graph: [graphError(503, "serviceNotAvailable"), "network", ok({ id: "x" })] },
        Effect.gen(function* () {
          const graph = yield* GraphClient;
          const fiber = yield* Effect.forkChild(graph.send(usersRequest));
          yield* TestClock.adjust(Duration.minutes(1));

          return yield* Fiber.join(fiber);
        }),
      );

      assert.deepStrictEqual(result, { id: "x" });
      assert.strictEqual(graphSent.length, 3);
    }),
  );

  it.effect("gives up after four retries and says the failure is worth retrying later", () =>
    Effect.gen(function* () {
      const throttled = graphError(429, "TooManyRequests", { "Retry-After": "1" });

      const { result, graphSent } = yield* withClient(
        { graph: Array(5).fill(throttled) },
        Effect.gen(function* () {
          const graph = yield* GraphClient;

          const fiber = yield* Effect.forkChild(
            Effect.flip(Effect.asVoid(graph.send(usersRequest))),
          );

          yield* TestClock.adjust(Duration.minutes(5));

          return yield* Fiber.join(fiber);
        }),
      );

      assert.strictEqual(graphSent.length, 5);
      assert.deepStrictEqual(
        Predicate.isTagged(result, "GraphRequestError")
          ? [result.status, result.code, result.retryable]
          : result._tag,
        [429, "TooManyRequests", true],
      );
    }),
  );

  it.effect("does not retry a 404", () =>
    Effect.gen(function* () {
      const { result, graphSent } = yield* withClient(
        { graph: [graphError(404, "ErrorItemNotFound")] },
        GraphClient.use((graph) => Effect.flip(Effect.asVoid(graph.send(usersRequest)))),
      );

      assert.strictEqual(graphSent.length, 1);
      assert.deepStrictEqual(
        Predicate.isTagged(result, "GraphRequestError")
          ? [result.status, result.code, result.retryable]
          : result._tag,
        [404, "ErrorItemNotFound", false],
      );
    }),
  );

  it.effect("drops its token after a 401 so the next call gets a new one", () =>
    Effect.gen(function* () {
      const { tokenSent } = yield* withClient(
        { graph: [graphError(401, "InvalidAuthenticationToken"), ok({ id: "x" })] },
        Effect.gen(function* () {
          const graph = yield* GraphClient;
          yield* Effect.flip(Effect.asVoid(graph.send(usersRequest)));
          yield* graph.send(usersRequest);
        }),
      );

      assert.strictEqual(tokenSent.length, 2);
    }),
  );
});

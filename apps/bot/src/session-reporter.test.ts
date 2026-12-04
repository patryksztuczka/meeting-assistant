import { assert, describe, it } from "@effect/vitest";
import { BotReport } from "@meeting-assistant/domain/meetings/bot-protocol";
import { DateTime, Duration, Effect, Fiber, Layer, Predicate, Ref, Schema } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import type { HttpClientRequest } from "effect/http";
import { TestClock } from "effect/testing";

import { deliveryOf, SessionReporter } from "./session-reporter.ts";

type Answer = number | "network";

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const SentEnvelope = Schema.fromJsonString(
  Schema.Struct({
    protocol: Schema.Finite,
    attempt: Schema.Finite,
    seq: Schema.Finite,
    at: Schema.String,
    report: Schema.Struct({ _tag: Schema.String }),
  }),
);

const SentHeartbeat = Schema.fromJsonString(
  Schema.Struct({
    report: Schema.Struct({
      participants: Schema.Finite,
      lastChunkSeq: Schema.NullOr(Schema.Finite),
    }),
  }),
);

const bodyOf = (request: HttpClientRequest.HttpClientRequest): string =>
  Predicate.isTagged(request.body, "Uint8Array") ? new TextDecoder().decode(request.body.body) : "";

const scripted = (answers: ReadonlyArray<Answer>) =>
  Effect.gen(function* () {
    const sent = yield* Ref.make<ReadonlyArray<Sent>>([]);
    const remaining = yield* Ref.make(answers);

    const client = HttpClient.make((request, url) =>
      Effect.gen(function* () {
        yield* Ref.update(sent, (all) => [
          ...all,
          {
            method: request.method,
            path: url.pathname,
            headers: request.headers,
            body: bodyOf(request),
          },
        ]);
        const [answer = 204, ...rest] = yield* Ref.get(remaining);
        yield* Ref.set(remaining, rest);

        if (answer === "network") {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "refused" }),
          });
        }

        return HttpClientResponse.fromWeb(request, new Response(null, { status: answer }));
      }),
    );

    return { client, sent };
  });

const withReporter = <A, E>(
  answers: ReadonlyArray<Answer>,
  body: (sent: Ref.Ref<ReadonlyArray<Sent>>) => Effect.Effect<A, E, SessionReporter>,
) =>
  Effect.gen(function* () {
    const { client, sent } = yield* scripted(answers);

    const layer = SessionReporter.layer({
      reportOrigin: "http://bot-session.internal",
      attempt: 2,
      heartbeatEvery: Duration.seconds(10),
    }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)));

    return yield* body(sent).pipe(Effect.provide(layer));
  });

const envelopes = (sent: ReadonlyArray<Sent>) =>
  sent.flatMap((request) => {
    if (request.path !== "/v1/reports") return [];
    const { seq, attempt, protocol, report } = Schema.decodeSync(SentEnvelope)(request.body);

    return [{ seq, attempt, protocol, tag: report._tag }];
  });

const ready = BotReport.cases.Ready.make({ botVersion: "test" });

const joining = BotReport.cases.Joining.make({});

const inLobby = BotReport.cases.InLobby.make({});

const left = BotReport.cases.Left.make({ reason: "stop_signal" });

describe("deliveryOf", () => {
  it("treats every 2xx as delivered", () => {
    assert.deepStrictEqual([200, 202, 204].map(deliveryOf), [
      "delivered",
      "delivered",
      "delivered",
    ]);
  });

  it("retries server errors, timeouts and rate limits", () => {
    assert.deepStrictEqual([500, 503, 408, 429].map(deliveryOf), [
      "retry",
      "retry",
      "retry",
      "retry",
    ]);
  });

  it("stops on 409 and gives up on other client errors", () => {
    assert.deepStrictEqual([409, 400, 404, 422].map(deliveryOf), [
      "stale",
      "rejected",
      "rejected",
      "rejected",
    ]);
  });
});

describe("SessionReporter", () => {
  it.effect("numbers the reports of an attempt in the order they were made", () =>
    withReporter([], (sent) =>
      Effect.gen(function* () {
        const reporter = yield* SessionReporter;

        yield* reporter.report(ready);
        yield* reporter.report(joining);
        yield* reporter.finish(left);

        assert.deepStrictEqual(envelopes(yield* Ref.get(sent)), [
          { seq: 0, attempt: 2, protocol: 1, tag: "Ready" },
          { seq: 1, attempt: 2, protocol: 1, tag: "Joining" },
          { seq: 2, attempt: 2, protocol: 1, tag: "Left" },
        ]);
      }),
    ),
  );

  it.effect("sends a report again with the same seq until the Durable Object takes it", () =>
    withReporter([503, "network", 204], (sent) =>
      Effect.gen(function* () {
        const reporter = yield* SessionReporter;
        const finishing = yield* Effect.forkChild(reporter.finish(ready));

        yield* TestClock.adjust(Duration.millis(500));
        yield* TestClock.adjust(Duration.seconds(1));
        yield* Fiber.join(finishing);

        assert.deepStrictEqual(
          envelopes(yield* Ref.get(sent)).map(({ seq, tag }) => [seq, tag]),
          [
            [0, "Ready"],
            [0, "Ready"],
            [0, "Ready"],
          ],
        );
      }),
    ),
  );

  it.effect("waits longer between retries but never more than 15 seconds", () =>
    withReporter([503, 503, 503, 503, 503, 503, 503, 204], (sent) =>
      Effect.gen(function* () {
        const reporter = yield* SessionReporter;
        const finishing = yield* Effect.forkChild(reporter.finish(ready));

        for (const delay of [0.5, 1, 2, 4, 8, 15]) {
          yield* TestClock.adjust(Duration.seconds(delay));
        }

        assert.strictEqual((yield* Ref.get(sent)).length, 7);

        yield* TestClock.adjust(Duration.seconds(15));
        yield* Fiber.join(finishing);
        assert.strictEqual((yield* Ref.get(sent)).length, 8);
      }),
    ),
  );

  it.effect("drops a report the Durable Object refuses and sends the next one", () =>
    withReporter([400, 204], (sent) =>
      Effect.gen(function* () {
        const reporter = yield* SessionReporter;

        yield* reporter.report(ready);
        yield* reporter.finish(joining);

        assert.deepStrictEqual(
          envelopes(yield* Ref.get(sent)).map(({ seq }) => seq),
          [0, 1],
        );
      }),
    ),
  );

  it.effect("stops reporting once the Durable Object says the attempt is stale", () =>
    withReporter([409], (sent) =>
      Effect.gen(function* () {
        const reporter = yield* SessionReporter;

        yield* reporter.report(ready);
        yield* reporter.finish(joining);
        const stale = yield* reporter.stale;

        assert.strictEqual(stale.attempt, 2);
        assert.deepStrictEqual(
          envelopes(yield* Ref.get(sent)).map(({ tag }) => tag),
          ["Ready"],
        );
      }),
    ),
  );

  it.effect("fails an upload the Durable Object calls stale", () =>
    withReporter([409], () =>
      Effect.gen(function* () {
        const reporter = yield* SessionReporter;

        const error = yield* reporter
          .uploadChunk({
            seq: 0,
            startedAt: DateTime.makeUnsafe("2026-12-04T10:00:00Z"),
            durationMs: 30_000,
            bytes: new Uint8Array([1, 2, 3]),
          })
          .pipe(Effect.flip);

        assert.strictEqual(error._tag, "StaleAttemptError");
      }),
    ),
  );

  it.effect("uploads an Audio Chunk to its attempt and seq with its timing headers", () =>
    withReporter([], (sent) =>
      Effect.gen(function* () {
        const reporter = yield* SessionReporter;

        yield* reporter.uploadChunk({
          seq: 5,
          startedAt: DateTime.makeUnsafe("2026-12-04T10:02:30Z"),
          durationMs: 30_000,
          bytes: new Uint8Array([79, 103, 103, 83]),
        });

        const [upload] = yield* Ref.get(sent);
        assert.strictEqual(upload?.method, "PUT");
        assert.strictEqual(upload?.path, "/v1/attempts/2/chunks/5");
        assert.strictEqual(upload?.headers["x-started-at"], "2026-12-04T10:02:30.000Z");
        assert.strictEqual(upload?.headers["x-duration-ms"], "30000");
        assert.strictEqual(upload?.headers["content-type"], "audio/ogg");
        assert.strictEqual(upload?.body, "OggS");
      }),
    ),
  );

  it.effect("uploads Speaker Timeline parts as JSON lines with their own seq", () =>
    withReporter([], (sent) =>
      Effect.gen(function* () {
        const reporter = yield* SessionReporter;
        const at = DateTime.makeUnsafe("2026-12-04T10:00:01Z");

        yield* reporter.uploadSpeakers([
          { at, speaker: "Alice Example", speaking: true },
          { at, speaker: "Bob Example", speaking: false },
        ]);
        yield* reporter.uploadSpeakers([]);
        yield* reporter.uploadSpeakers([{ at, speaker: "Bob Example", speaking: true }]);

        const parts = yield* Ref.get(sent);
        assert.deepStrictEqual(
          parts.map(({ path }) => path),
          ["/v1/attempts/2/speakers/0", "/v1/attempts/2/speakers/1"],
        );
        assert.deepStrictEqual(parts[0]?.body.trim().split("\n"), [
          '{"at":"2026-12-04T10:00:01.000Z","speaker":"Alice Example","speaking":true}',
          '{"at":"2026-12-04T10:00:01.000Z","speaker":"Bob Example","speaking":false}',
        ]);
      }),
    ),
  );

  it.effect("sends a Heartbeat every 10 seconds with the participants and the last chunk", () =>
    withReporter([], (sent) =>
      Effect.gen(function* () {
        const reporter = yield* SessionReporter;

        yield* reporter.report(inLobby);
        yield* TestClock.adjust(Duration.seconds(10));
        yield* reporter.noteParticipants(3);
        yield* reporter.uploadChunk({
          seq: 0,
          startedAt: DateTime.makeUnsafe("2026-12-04T10:00:00Z"),
          durationMs: 30_000,
          bytes: new Uint8Array([1]),
        });
        yield* TestClock.adjust(Duration.seconds(10));
        yield* reporter.finish(left);

        const heartbeats = (yield* Ref.get(sent)).flatMap((request) =>
          request.body.includes('"Heartbeat"')
            ? [Schema.decodeSync(SentHeartbeat)(request.body).report]
            : [],
        );

        assert.deepStrictEqual(heartbeats, [
          { participants: 0, lastChunkSeq: null },
          { participants: 3, lastChunkSeq: 0 },
        ]);
      }),
    ),
  );

  it.effect("stops the Heartbeat once the last report is sent", () =>
    withReporter([], (sent) =>
      Effect.gen(function* () {
        const reporter = yield* SessionReporter;

        yield* reporter.finish(left);
        yield* reporter.report(joining);
        yield* TestClock.adjust(Duration.seconds(30));

        assert.deepStrictEqual(
          envelopes(yield* Ref.get(sent)).map(({ tag }) => tag),
          ["Left"],
        );
      }),
    ),
  );
});

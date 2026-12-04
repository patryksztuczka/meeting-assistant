import { Duration, Effect, Option, Schedule, Schema } from "effect";
import { HttpClient } from "effect/http";
import type { HttpClientResponse } from "effect/http";

import { GraphRequestError, GraphResponseError } from "./graph.errors.ts";

const ATTEMPT_TIMEOUT = Duration.seconds(10);

const RETRIES = 4;

const FIRST_RETRY_DELAY = Duration.seconds(1);

export const resilient = <E>(client: HttpClient.HttpClient.With<E>) =>
  client.pipe(
    HttpClient.transformResponse(Effect.timeout(ATTEMPT_TIMEOUT)),
    HttpClient.retryTransient({
      schedule: Schedule.exponential(FIRST_RETRY_DELAY),
      times: RETRIES,
    }),
  );

const isRetryableStatus = (status: number) => status === 408 || status === 429 || status >= 500;

const ErrorBody = Schema.Struct({
  error: Schema.Union([
    Schema.String,
    Schema.Struct({ code: Schema.String, innerError: Schema.optional(Schema.Unknown) }),
  ]),
});

const decodeErrorBody = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorBody));

const codeOf = (text: string): string | null =>
  Option.match(decodeErrorBody(text), {
    onNone: () => null,
    onSome: ({ error }) => (Schema.is(Schema.String)(error) ? error : error.code),
  });

export const transportFailure = (target: string) => (cause: unknown) =>
  new GraphRequestError({ target, status: null, code: null, retryable: true, cause });

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export const replyBody = (target: string, response: HttpClientResponse.HttpClientResponse) =>
  Effect.gen(function* () {
    const text = yield* response.text.pipe(Effect.mapError(transportFailure(target)));

    if (response.status < 200 || response.status >= 300) {
      return yield* new GraphRequestError({
        target,
        status: response.status,
        code: codeOf(text),
        retryable: isRetryableStatus(response.status),
        cause: text,
      });
    }

    if (text.trim() === "") return null;

    return yield* decodeJson(text).pipe(
      Effect.mapError((cause) => new GraphResponseError({ target, cause })),
    );
  });

export const decodeReply =
  <A>(schema: Schema.ConstraintDecoder<A>, target: string) =>
  <E>(body: Effect.Effect<unknown, E>) =>
    Effect.flatMap(body, Schema.decodeUnknownEffect(schema)).pipe(
      Effect.catchTag("SchemaError", (cause) =>
        Effect.fail(new GraphResponseError({ target, cause })),
      ),
    );

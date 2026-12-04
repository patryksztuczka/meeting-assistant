import type { Message } from "@alchemy.run/cloudflare/Queues";
import { assert, describe, it } from "@effect/vitest";
import { CalendarJobPublishError } from "@meeting-assistant/core/calendar";
import { DateTime, Effect, Stream } from "effect";

import { settleEach } from "./queue-messages.ts";

const outcomes = {
  first: Effect.void,
  broken: Effect.fail(new CalendarJobPublishError({ cause: "Queue unavailable" })),
  third: Effect.void,
  dying: Effect.die("a bug in the handler"),
} satisfies Readonly<Record<string, Effect.Effect<void, CalendarJobPublishError>>>;

const recordedMessage = <Body extends string>(
  body: Body,
  settled: Array<string>,
): Message<Body> => ({
  id: body,
  timestamp: DateTime.toDate(DateTime.makeUnsafe(0)),
  body,
  attempts: 1,
  ack: () => settled.push(`ack ${body}`),
  retry: () => settled.push(`retry ${body}`),
});

describe("settleEach", () => {
  it.effect(
    "acknowledges each message that was handled and retries only the ones that failed",
    () =>
      Effect.gen(function* () {
        const settled: Array<string> = [];

        const messages = (["first", "broken", "third", "dying"] as const).map((body) =>
          recordedMessage(body, settled),
        );

        yield* settleEach(
          Stream.fromIterable(messages),
          2,
          (body: keyof typeof outcomes) => outcomes[body],
        );

        assert.deepStrictEqual(settled.toSorted(), [
          "ack first",
          "ack third",
          "retry broken",
          "retry dying",
        ]);
      }),
  );
});

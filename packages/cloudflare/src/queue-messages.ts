import type { Message } from "@alchemy.run/cloudflare/Queues";
import { Effect, Stream } from "effect";

export const settleEach = <Body, E, R>(
  messages: Stream.Stream<Message<Body>>,
  concurrency: number,
  handle: (body: Body) => Effect.Effect<void, E, R>,
): Effect.Effect<void, never, R> =>
  messages.pipe(
    Stream.mapEffect(
      (message) =>
        handle(message.body).pipe(
          Effect.matchCauseEffect({
            onSuccess: () => Effect.sync(() => message.ack()),
            onFailure: (cause) =>
              Effect.logWarning("Queue message failed; the queue delivers it again", {
                messageId: message.id,
                attempts: message.attempts,
                cause,
              }).pipe(Effect.andThen(Effect.sync(() => message.retry()))),
          }),
        ),
      { concurrency },
    ),
    Stream.runDrain,
  );

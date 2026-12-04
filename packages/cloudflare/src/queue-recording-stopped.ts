import type { WriteQueueClient } from "@alchemy.run/cloudflare/Queues";
import {
  RecordingStopped,
  RecordingStoppedPublishError,
  RecordingStoppedPublisher,
} from "@meeting-assistant/core/meetings";
import { RuntimeContext } from "alchemy";
import { Effect, Layer, Schema } from "effect";

const layer = (queue: WriteQueueClient) =>
  Layer.succeed(RecordingStoppedPublisher, {
    publish: (message) =>
      Schema.encodeEffect(RecordingStopped)(message).pipe(
        Effect.flatMap((body) => queue.send(body, { contentType: "json" })),
        Effect.mapError(
          (cause) =>
            new RecordingStoppedPublishError({ botSessionId: message.botSessionId, cause }),
        ),
        Effect.provide(RuntimeContext.phantom),
      ),
  });

export const QueueRecordingStoppedPublisher = { layer };

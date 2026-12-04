import * as Cloudflare from "@alchemy.run/cloudflare";
import { Stack } from "alchemy/Stack";
import { Effect } from "effect";

const QUEUE_NAME_LENGTH = 63;

export const RecordingStoppedQueue = Cloudflare.Queues.Queue("RecordingStopped");

export const RecordingStoppedDeadLetters = Effect.gen(function* () {
  const stack = yield* Stack;

  const name = `${stack.name}-${stack.stage}-recording-stopped-dlq`
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]/gu, "-")
    .slice(-QUEUE_NAME_LENGTH);

  yield* Cloudflare.Queues.Queue("RecordingStoppedDeadLetters", { name });

  return name;
});

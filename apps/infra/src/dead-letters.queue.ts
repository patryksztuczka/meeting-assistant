import * as Cloudflare from "@alchemy.run/cloudflare";
import { Stack } from "alchemy/Stack";
import { Effect } from "effect";

const QUEUE_NAME_LENGTH = 63;

export const deadLetterQueue = (logicalId: string, slug: string) =>
  Effect.gen(function* () {
    const stack = yield* Stack;

    const name = `${stack.name}-${stack.stage}-${slug}-dlq`
      .toLowerCase()
      .replaceAll(/[^a-z0-9-]/gu, "-")
      .slice(-QUEUE_NAME_LENGTH);

    yield* Cloudflare.Queues.Queue(logicalId, { name });

    return name;
  });

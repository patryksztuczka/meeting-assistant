import * as Cloudflare from "@alchemy.run/cloudflare";

import { deadLetterQueue } from "./dead-letters.queue.ts";

export const RecordingStoppedQueue = Cloudflare.Queues.Queue("RecordingStopped");

export const RecordingStoppedDeadLetters = deadLetterQueue(
  "RecordingStoppedDeadLetters",
  "recording-stopped",
);

import * as Cloudflare from "@alchemy.run/cloudflare";

import { deadLetterQueue } from "./dead-letters.queue.ts";

export const SyncJobsQueue = Cloudflare.Queues.Queue("SyncJobs");

export const SyncJobsDeadLetters = deadLetterQueue("SyncJobsDeadLetters", "sync-jobs");

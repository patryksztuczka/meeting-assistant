import {
  CalendarChanges,
  CalendarEventsChanged,
  CalendarJobs,
} from "@meeting-assistant/core/calendar";
import { DirectorySyncRequested, OrganizationJobs } from "@meeting-assistant/core/organization";
import { Context, Effect, Layer, Ref } from "effect";

import type { SyncJob } from "../queues/sync-jobs.consumer.ts";

export interface RecordedSyncJobsApi {
  readonly take: Effect.Effect<ReadonlyArray<SyncJob>>;
}

export class RecordedSyncJobs extends Context.Service<RecordedSyncJobs, RecordedSyncJobsApi>()(
  "meeting-assistant/api/testing/RecordedSyncJobs",
) {
  static readonly layer = Layer.effectContext(
    Effect.gen(function* () {
      const queued = yield* Ref.make<ReadonlyArray<SyncJob>>([]);

      const put = (jobs: ReadonlyArray<SyncJob>) =>
        Ref.update(queued, (earlier) => [...earlier, ...jobs]);

      return Context.make(RecordedSyncJobs, { take: Ref.getAndSet(queued, []) }).pipe(
        Context.add(OrganizationJobs, {
          requestDirectorySync: put([DirectorySyncRequested.make({})]),
        }),
        Context.add(CalendarJobs, { enqueue: put }),
        Context.add(CalendarChanges, {
          publish: (iCalUIds) =>
            iCalUIds.length === 0 ? Effect.void : put([CalendarEventsChanged.make({ iCalUIds })]),
        }),
      );
    }),
  );
}

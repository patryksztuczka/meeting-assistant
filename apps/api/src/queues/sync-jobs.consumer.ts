import {
  CalendarEventsChanged,
  CalendarJob,
  CalendarSyncService,
} from "@meeting-assistant/core/calendar";
import { MeetingsService } from "@meeting-assistant/core/meetings";
import { DirectorySync, DirectorySyncRequested } from "@meeting-assistant/core/organization";
import { Effect, Schema } from "effect";

export const SyncJob = Schema.Union([DirectorySyncRequested, CalendarEventsChanged, CalendarJob]);

export type SyncJob = typeof SyncJob.Type;

const decodeSyncJob = Schema.decodeEffect(SyncJob);

export const handleSyncJob = Effect.fn("handleSyncJob")(function* (body: typeof SyncJob.Encoded) {
  const job = yield* decodeSyncJob(body);

  if (Schema.is(DirectorySyncRequested)(job)) {
    return yield* Effect.asVoid(DirectorySync.use((directory) => directory.run));
  }

  if (Schema.is(CalendarEventsChanged)(job)) {
    return yield* MeetingsService.use((meetings) => meetings.syncFromCalendar(job.iCalUIds));
  }

  return yield* CalendarSyncService.use((sync) => sync.run(job));
});

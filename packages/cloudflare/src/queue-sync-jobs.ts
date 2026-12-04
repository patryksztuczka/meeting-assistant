import type { WriteQueueClient } from "@alchemy.run/cloudflare/Queues";
import {
  CalendarChanges,
  CalendarEventsChanged,
  CalendarJob,
  CalendarJobPublishError,
  CalendarJobs,
} from "@meeting-assistant/core/calendar";
import {
  DirectorySyncRequested,
  OrganizationJobPublishError,
  OrganizationJobs,
} from "@meeting-assistant/core/organization";
import { RuntimeContext } from "alchemy";
import { Array as Arr, Context, Effect, Layer, Schema } from "effect";

const MAX_BATCH_MESSAGES = 100;

const layer = (queue: WriteQueueClient) => {
  const sendAll = <S extends Schema.Encoder<unknown>>(schema: S, jobs: ReadonlyArray<S["Type"]>) =>
    Effect.forEach(
      Arr.chunksOf(jobs, MAX_BATCH_MESSAGES),
      (chunk) =>
        Effect.forEach(chunk, (job) => Schema.encodeEffect(schema)(job)).pipe(
          Effect.orDie,
          Effect.flatMap((bodies) =>
            queue.sendBatch(bodies.map((body) => ({ body, contentType: "json" as const }))),
          ),
        ),
      { discard: true },
    ).pipe(Effect.provide(RuntimeContext.phantom));

  const organizationJobs = OrganizationJobs.of({
    requestDirectorySync: sendAll(DirectorySyncRequested, [DirectorySyncRequested.make({})]).pipe(
      Effect.mapError((cause) => new OrganizationJobPublishError({ cause })),
      Effect.withSpan("QueueSyncJobs.requestDirectorySync"),
    ),
  });

  const calendarJobs = CalendarJobs.of({
    enqueue: (jobs) =>
      sendAll(CalendarJob, jobs).pipe(
        Effect.mapError((cause) => new CalendarJobPublishError({ cause })),
        Effect.withSpan("QueueSyncJobs.enqueue"),
      ),
  });

  const calendarChanges = CalendarChanges.of({
    publish: (iCalUIds) =>
      Arr.isReadonlyArrayNonEmpty(iCalUIds)
        ? sendAll(CalendarEventsChanged, [CalendarEventsChanged.make({ iCalUIds })]).pipe(
            Effect.catch((cause) =>
              Effect.logError("Calendar change not queued; the sweep replans it", {
                iCalUIds,
                cause,
              }),
            ),
            Effect.withSpan("QueueSyncJobs.publish"),
          )
        : Effect.void,
  });

  return Layer.succeedContext(
    Context.make(OrganizationJobs, organizationJobs).pipe(
      Context.add(CalendarJobs, calendarJobs),
      Context.add(CalendarChanges, calendarChanges),
    ),
  );
};

export const QueueSyncJobs = { layer };

import { assert, describe, it } from "@effect/vitest";
import {
  CalendarEventsChanged,
  CalendarJob,
  CalendarSyncService,
  GraphEventId,
  ICalUId,
} from "@meeting-assistant/core/calendar";
import { MeetingsService } from "@meeting-assistant/core/meetings";
import { DirectorySync, DirectorySyncRequested } from "@meeting-assistant/core/organization";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { Effect, Layer, Schema } from "effect";

import { SyncJob, handleSyncJob } from "./sync-jobs.consumer.ts";

const encode = Schema.encodeSync(SyncJob);

const handled = (job: SyncJob) =>
  Effect.gen(function* () {
    const calls: Array<string> = [];

    yield* handleSyncJob(encode(job)).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(DirectorySync)({
            run: Effect.sync(() => calls.push("DirectorySync.run")).pipe(
              Effect.as({ joined: 1, left: 0, updated: 0 }),
            ),
          }),
          Layer.mock(MeetingsService)({
            syncFromCalendar: (iCalUIds) =>
              Effect.sync(() =>
                calls.push(`MeetingsService.syncFromCalendar ${iCalUIds.join(",")}`),
              ),
          }),
          Layer.mock(CalendarSyncService)({
            run: (calendarJob) =>
              Effect.sync(() => calls.push(`CalendarSyncService.run ${calendarJob._tag}`)),
          }),
        ),
      ),
    );

    return calls;
  });

const ana = UserId.make("user-ana");

describe("handleSyncJob", () => {
  it.effect("runs Directory sync for a Directory sync request", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* handled(DirectorySyncRequested.make({})), [
        "DirectorySync.run",
      ]);
    }),
  );

  it.effect("plans the changed iCalUIds when Calendar rings the doorbell", () =>
    Effect.gen(function* () {
      const job = CalendarEventsChanged.make({
        iCalUIds: [ICalUId.make("040000008200E-1"), ICalUId.make("040000008200E-2")],
      });

      assert.deepStrictEqual(yield* handled(job), [
        "MeetingsService.syncFromCalendar 040000008200E-1,040000008200E-2",
      ]);
    }),
  );

  it.effect("hands every calendar job to Calendar", () =>
    Effect.gen(function* () {
      const jobs = [
        CalendarJob.cases.EventChanged.make({
          memberId: ana,
          eventId: GraphEventId.make("AAMk-1"),
        }),
        CalendarJob.cases.ReconcileMember.make({ memberId: ana, horizon: "near" }),
        CalendarJob.cases.KeepSubscription.make({ memberId: ana }),
      ];

      const calls = yield* Effect.forEach(jobs, handled);

      assert.deepStrictEqual(calls.flat(), [
        "CalendarSyncService.run EventChanged",
        "CalendarSyncService.run ReconcileMember",
        "CalendarSyncService.run KeepSubscription",
      ]);
    }),
  );
});

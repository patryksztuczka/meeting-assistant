import { CalendarSyncService } from "@meeting-assistant/core/calendar";
import { MeetingsService } from "@meeting-assistant/core/meetings";
import { ConnectionService } from "@meeting-assistant/core/organization";
import { Effect } from "effect";

const wakeOverdueBotSessions = MeetingsService.use((meetings) => meetings.wakeOverdue).pipe(
  Effect.tap((woken) => Effect.logInfo("Overdue Bot Sessions woken", { woken })),
  Effect.asVoid,
);

const reconcileNear = Effect.gen(function* () {
  const queued = yield* CalendarSyncService.use((sync) => sync.schedule("near"));
  const replanned = yield* MeetingsService.use((meetings) => meetings.syncStale);

  yield* Effect.logInfo("Near Reconciliation queued and stale Meetings replanned", {
    queued,
    replanned,
  });
});

const reconcileFar = CalendarSyncService.use((sync) => sync.schedule("far")).pipe(
  Effect.tap((queued) =>
    Effect.logInfo("Far Reconciliation and subscription upkeep queued", { queued }),
  ),
  Effect.asVoid,
);

const requestDirectorySync = ConnectionService.use(
  (connections) => connections.requestDirectorySync,
);

export interface Cron {
  readonly expression: string;
  readonly run: Effect.Effect<
    void,
    never,
    CalendarSyncService | ConnectionService | MeetingsService
  >;
}

export const crons: ReadonlyArray<Cron> = [
  { expression: "* * * * *", run: wakeOverdueBotSessions },
  { expression: "*/5 * * * *", run: reconcileNear },
  { expression: "7 * * * *", run: reconcileFar },
  { expression: "23 3 * * *", run: requestDirectorySync },
];

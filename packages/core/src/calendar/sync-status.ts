import { CalendarSyncStatus } from "@meeting-assistant/domain/calendar/calendar-sync-status";
import { Array as Arr, DateTime, Option } from "effect";

import type { MemberSyncState, StoredSubscription } from "./calendar-sync.store.ts";

export interface SyncStatusInput {
  readonly connected: boolean;
  readonly state: Option.Option<MemberSyncState>;
  readonly subscription: Option.Option<StoredSubscription>;
  readonly now: DateTime.Utc;
}

const latest = (times: ReadonlyArray<Option.Option<DateTime.Utc>>) =>
  Arr.match(Arr.getSomes(times), {
    onEmpty: () => Option.none<DateTime.Utc>(),
    onNonEmpty: (all) => Option.some(Arr.max(all, DateTime.Order)),
  });

const stateOf = (connected: boolean, failing: boolean, synced: boolean) => {
  if (!connected) return "waiting_for_connection";

  if (failing) return "failing";

  return synced ? "current" : "starting";
};

export const syncStatusOf = (input: SyncStatusInput): CalendarSyncStatus => {
  const lastSyncedAt = Option.flatMap(input.state, (state) =>
    latest([state.nearReconciledAt, state.farReconciledAt]),
  );

  const failure = Option.flatMap(input.state, (state) => state.failure);

  const changeNotifications =
    input.connected &&
    Option.exists(input.subscription, (subscription) =>
      DateTime.isLessThan(input.now, subscription.expiresAt),
    );

  return new CalendarSyncStatus({
    state: stateOf(input.connected, Option.isSome(failure), Option.isSome(lastSyncedAt)),
    changeNotifications,
    lastSyncedAt: Option.getOrNull(lastSyncedAt),
    detail: Option.getOrNull(Option.map(failure, ({ detail }) => detail)),
  });
};

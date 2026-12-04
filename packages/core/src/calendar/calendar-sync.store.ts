import type { UserId } from "@meeting-assistant/domain/identity/user";
import { Context } from "effect";
import type { DateTime, Effect, Option } from "effect";

import type { DeltaCursor, SubscriptionId } from "./calendar-event.ts";

export interface StoredSubscription {
  readonly id: SubscriptionId;
  readonly memberId: UserId;
  readonly clientStateHash: string;
  readonly expiresAt: DateTime.Utc;
  readonly createdAt: DateTime.Utc;
  readonly renewedAt: Option.Option<DateTime.Utc>;
}

export interface SyncFailure {
  readonly since: DateTime.Utc;
  readonly detail: string;
}

export interface MemberSyncState {
  readonly memberId: UserId;
  readonly version: number;
  readonly deltaWindowStart: Option.Option<DateTime.Utc>;
  readonly deltaCursor: Option.Option<DeltaCursor>;
  readonly nearReconciledAt: Option.Option<DateTime.Utc>;
  readonly farReconciledAt: Option.Option<DateTime.Utc>;
  readonly failure: Option.Option<SyncFailure>;
}

export type SyncStateSaveResult = "saved" | "stale";

export interface CalendarSyncStoreApi {
  readonly subscriptions: Effect.Effect<ReadonlyArray<StoredSubscription>>;
  readonly subscriptionsById: (
    ids: ReadonlyArray<SubscriptionId>,
  ) => Effect.Effect<ReadonlyArray<StoredSubscription>>;
  readonly subscriptionOf: (memberId: UserId) => Effect.Effect<Option.Option<StoredSubscription>>;
  readonly saveSubscription: (subscription: StoredSubscription) => Effect.Effect<void>;
  readonly removeSubscription: (id: SubscriptionId) => Effect.Effect<void>;
  readonly statesOf: (
    memberIds: ReadonlyArray<UserId>,
  ) => Effect.Effect<ReadonlyArray<MemberSyncState>>;
  readonly saveState: (
    state: MemberSyncState,
    expectedVersion: number,
  ) => Effect.Effect<SyncStateSaveResult>;
  readonly claimRun: (key: string, at: DateTime.Utc) => Effect.Effect<boolean>;
  readonly completeRun: (key: string, at: DateTime.Utc) => Effect.Effect<void>;
}

export class CalendarSyncStore extends Context.Service<CalendarSyncStore, CalendarSyncStoreApi>()(
  "meeting-assistant/core/calendar/CalendarSyncStore",
) {}

// @effect-diagnostics unstableApiUsage:off -- a Graph Subscription's clientState is secure random bytes and SHA-256 from Crypto (defaults.random), and tsconfig.base.json does not list effect/Crypto in allowedUnstableApis yet.
import type { UserId } from "@meeting-assistant/domain/identity/user";
import { Array as Arr, Context, Crypto, DateTime, Effect, Layer, Option, Redacted } from "effect";
import { Base64Url } from "effect/encoding";

import { OrganizationService } from "../organization/index.ts";
import type { EntraObjectId, OrganizationSettings } from "../organization/index.ts";
import { CalendarEventStore, CopyChange } from "./calendar-event.store.ts";
import type { GraphEventId, ReconciliationHorizon, SubscriptionId } from "./calendar-event.ts";
import { CalendarJob, CalendarJobs } from "./calendar-jobs.ts";
import type { ChangeNotice, LifecycleNotice } from "./calendar-notices.ts";
import { CalendarSource, FetchedEvent } from "./calendar-source.ts";
import { CalendarSubscriptions } from "./calendar-subscriptions.ts";
import { CalendarSyncStore } from "./calendar-sync.store.ts";
import type { MemberSyncState, StoredSubscription } from "./calendar-sync.store.ts";
import { farWindow, nearWindow, sameInstant, scheduleRunKey } from "./calendar-windows.ts";
import { CalendarJobRetryableError } from "./calendar.errors.ts";
import type {
  CalendarSourceError,
  CalendarSubscriptionError,
  DeltaCursorExpiredError,
} from "./calendar.errors.ts";
import { CopyWriter } from "./copy-writer.service.ts";
import { missedIds } from "./listing-diff.ts";

export interface CalendarSyncServiceApi {
  readonly acceptNotifications: (notices: ReadonlyArray<ChangeNotice>) => Effect.Effect<void>;
  readonly acceptLifecycle: (notices: ReadonlyArray<LifecycleNotice>) => Effect.Effect<void>;
  readonly run: (job: CalendarJob) => Effect.Effect<void, CalendarJobRetryableError>;
  readonly schedule: (horizon: ReconciliationHorizon) => Effect.Effect<number>;
}

const CLIENT_STATE_BYTES = 32;

const SUBSCRIPTION_LIFETIME = { days: 6, hours: 20 };

const RENEW_WITHIN = { hours: 48 };

const UPKEEP_GAP = { minutes: 10 };

const FORGET_AFTER = { days: 7 };

const STATE_SAVE_ATTEMPTS = 5;

const FAILURE_DETAILS: Record<CalendarSourceError["reason"], string> = {
  no_mailbox: "This person has no Exchange mailbox.",
  forbidden:
    "Microsoft 365 refused to share this calendar. An Admin can check that Admin Consent granted Calendars.Read.",
  unavailable: "Microsoft Graph did not answer when this calendar was last read.",
};

interface MemberMailbox {
  readonly memberId: UserId;
  readonly mailbox: EntraObjectId;
}

const initialState = (memberId: UserId): MemberSyncState => ({
  memberId,
  version: 0,
  deltaWindowStart: Option.none(),
  deltaCursor: Option.none(),
  nearReconciledAt: Option.none(),
  farReconciledAt: Option.none(),
  failure: Option.none(),
});

const make = Effect.gen(function* () {
  const organization = yield* OrganizationService;
  const source = yield* CalendarSource;
  const subscriptions = yield* CalendarSubscriptions;
  const events = yield* CalendarEventStore;
  const sync = yield* CalendarSyncStore;
  const jobs = yield* CalendarJobs;
  const crypto = yield* Crypto.Crypto;
  const writer = yield* CopyWriter;

  const retryable = (memberId: UserId) => (cause: unknown) =>
    new CalendarJobRetryableError({ memberId, cause });

  const connectedMailboxes = Effect.map(organization.snapshot, (snapshot) =>
    Option.isNone(snapshot.connection)
      ? Option.none<ReadonlyArray<MemberMailbox>>()
      : Option.some(
          snapshot.members.flatMap((member) =>
            Option.match(member.objectId, {
              onNone: () => [],
              onSome: (mailbox) => [{ memberId: member.userId, mailbox }],
            }),
          ),
        ),
  );

  const mailboxOf = (memberId: UserId) =>
    Effect.map(connectedMailboxes, (mailboxes) =>
      Option.flatMap(mailboxes, (all) =>
        Arr.findFirst(all, (member) => member.memberId === memberId),
      ),
    );

  const stateOf = (memberId: UserId) =>
    Effect.map(sync.statesOf([memberId]), (states) =>
      Option.getOrElse(Arr.head(states), () => initialState(memberId)),
    );

  const updateState = Effect.fnUntraced(function* (
    memberId: UserId,
    change: (state: MemberSyncState) => MemberSyncState,
  ) {
    for (let attempt = 1; attempt <= STATE_SAVE_ATTEMPTS; attempt++) {
      const current = yield* stateOf(memberId);

      if ((yield* sync.saveState(change(current), current.version)) === "saved") {
        return;
      }
    }

    yield* Effect.logWarning("Calendar sync state kept changing; not saved", { memberId });
  });

  const recordFailure = Effect.fnUntraced(function* (memberId: UserId, error: CalendarSourceError) {
    const now = yield* DateTime.now;

    yield* Effect.logWarning("Calendar not readable", {
      memberId,
      reason: error.reason,
      cause: error.cause,
    });

    yield* updateState(memberId, (state) => ({
      ...state,
      failure: Option.some({
        since: Option.match(state.failure, {
          onNone: () => now,
          onSome: (failure) => failure.since,
        }),
        detail: FAILURE_DETAILS[error.reason],
      }),
    }));
  });

  const settleSourceErrors =
    (memberId: UserId) =>
    <A, R>(
      effect: Effect.Effect<A, CalendarSourceError | DeltaCursorExpiredError, R>,
    ): Effect.Effect<void, CalendarJobRetryableError, R> =>
      effect.pipe(
        Effect.asVoid,
        Effect.catchTags({
          CalendarSourceError: (error) =>
            error.retryable
              ? Effect.fail(retryable(memberId)(error))
              : recordFailure(memberId, error),
          DeltaCursorExpiredError: (error) => Effect.fail(retryable(memberId)(error)),
        }),
      );

  const settleSubscriptionErrors =
    (memberId: UserId) =>
    <A, R>(
      effect: Effect.Effect<A, CalendarSubscriptionError, R>,
    ): Effect.Effect<void, CalendarJobRetryableError, R> =>
      effect.pipe(
        Effect.asVoid,
        Effect.catchTag("CalendarSubscriptionError", (error) =>
          error.retryable
            ? Effect.fail(retryable(memberId)(error))
            : Effect.logWarning("Graph Subscription not kept", {
                memberId,
                operation: error.operation,
                cause: error.cause,
              }),
        ),
      );

  const refreshEvent = Effect.fnUntraced(function* (member: MemberMailbox, eventId: GraphEventId) {
    const fetched = yield* source.getEvent(member.mailbox, eventId);

    const changes = yield* FetchedEvent.match(fetched, {
      Found: ({ event }): Effect.Effect<ReadonlyArray<CopyChange>, CalendarSourceError> =>
        writer.upsertsOf([event]),
      NotFound: () =>
        Effect.gen(function* () {
          const occurrences = yield* events.storedOfSeries(member.memberId, eventId);
          const refetched = yield* writer.fetchByIds(member.mailbox, missedIds(occurrences, []));

          return [CopyChange.cases.Remove.make({ graphEventId: eventId }), ...refetched];
        }),
      SeriesMaster: ({ id }) =>
        Effect.gen(function* () {
          const listed = yield* source.listOccurrences(
            member.mailbox,
            id,
            farWindow(yield* DateTime.now),
          );

          const stored = yield* events.storedOfSeries(member.memberId, id);
          const refetched = yield* writer.fetchByIds(member.mailbox, missedIds(stored, listed));

          return [...(yield* writer.upsertsOf(listed)), ...refetched];
        }),
    });

    yield* writer.write(member.memberId, changes);
  });

  const reconcileNear = Effect.fnUntraced(function* (member: MemberMailbox) {
    const now = yield* DateTime.now;
    const window = nearWindow(now);
    const listed = yield* source.listWindow(member.mailbox, window);
    const stored = yield* events.storedIn(member.memberId, window);
    const refetched = yield* writer.fetchByIds(member.mailbox, missedIds(stored, listed));

    yield* writer.write(member.memberId, [...(yield* writer.upsertsOf(listed)), ...refetched]);

    yield* updateState(member.memberId, (state) => ({
      ...state,
      nearReconciledAt: Option.some(now),
      failure: Option.none(),
    }));
  });

  const reconcileFar = Effect.fnUntraced(function* (member: MemberMailbox) {
    const now = yield* DateTime.now;
    const window = farWindow(now);
    const state = yield* stateOf(member.memberId);

    const cursor = Option.filter(state.deltaCursor, () =>
      Option.exists(state.deltaWindowStart, (start) => sameInstant(start, window.from)),
    );

    const page = yield* source.readChanges(member.mailbox, window, cursor).pipe(
      Effect.catchTag("DeltaCursorExpiredError", () =>
        Effect.andThen(
          Effect.logInfo("Delta link expired; reading the window again", {
            memberId: member.memberId,
          }),
          source.readChanges(member.mailbox, window, Option.none()),
        ),
      ),
    );

    const stored = page.fullListing ? yield* events.storedIn(member.memberId, window) : [];

    const toFetch = Arr.dedupe([...page.removed, ...missedIds(stored, page.changed)]);

    const refetched = yield* writer.fetchByIds(member.mailbox, toFetch);

    yield* writer.write(member.memberId, [
      ...(yield* writer.upsertsOf(page.changed)),
      ...refetched,
    ]);

    const saved = yield* sync.saveState(
      {
        ...state,
        deltaWindowStart: Option.some(window.from),
        deltaCursor: Option.some(page.cursor),
        farReconciledAt: Option.some(now),
        failure: Option.none(),
      },
      state.version,
    );

    if (saved === "stale") {
      yield* Effect.logInfo("Delta link moved on in another run; keeping that one", {
        memberId: member.memberId,
      });
    }
  });

  const createSubscription = Effect.fnUntraced(function* (
    member: MemberMailbox,
    previous: Option.Option<StoredSubscription>,
  ) {
    const now = yield* DateTime.now;

    const clientState = Base64Url.encode(
      yield* crypto.randomBytes(CLIENT_STATE_BYTES).pipe(Effect.orDie),
    );

    const created = yield* subscriptions.create(
      member.mailbox,
      Redacted.make(clientState),
      DateTime.add(now, SUBSCRIPTION_LIFETIME),
    );

    if (Option.isSome(previous) && previous.value.id !== created.id) {
      yield* sync.removeSubscription(previous.value.id);
    }

    yield* sync.saveSubscription({
      id: created.id,
      memberId: member.memberId,
      clientStateHash: yield* writer.sha256(clientState),
      expiresAt: created.expiresAt,
      createdAt: now,
      renewedAt: Option.none(),
    });

    yield* Effect.logInfo("Graph Subscription created", {
      memberId: member.memberId,
      subscriptionId: created.id,
    });
  });

  const upkeptLately = (subscription: StoredSubscription, now: DateTime.Utc) =>
    Option.exists(subscription.renewedAt, (renewedAt) =>
      DateTime.isLessThan(now, DateTime.add(renewedAt, UPKEEP_GAP)),
    );

  const needsUpkeep = (subscription: StoredSubscription, now: DateTime.Utc) =>
    DateTime.isLessThan(subscription.expiresAt, DateTime.add(now, RENEW_WITHIN));

  const dropSubscription = Effect.fnUntraced(function* (subscription: StoredSubscription) {
    yield* subscriptions.remove(subscription.id);
    yield* sync.removeSubscription(subscription.id);

    yield* Effect.logInfo("Graph Subscription removed", {
      memberId: subscription.memberId,
      subscriptionId: subscription.id,
    });
  });

  const keepSubscription = Effect.fnUntraced(function* (memberId: UserId) {
    if (!subscriptions.enabled) {
      return;
    }

    const member = yield* mailboxOf(memberId);
    const stored = yield* sync.subscriptionOf(memberId);

    if (Option.isNone(member)) {
      if (Option.isSome(stored)) {
        yield* dropSubscription(stored.value);
      }

      return;
    }

    const now = yield* DateTime.now;

    if (Option.isNone(stored) || !DateTime.isLessThan(now, stored.value.expiresAt)) {
      return yield* createSubscription(member.value, stored);
    }

    const subscription = stored.value;

    if (!needsUpkeep(subscription, now) || upkeptLately(subscription, now)) {
      return;
    }

    yield* subscriptions.renew(subscription.id, DateTime.add(now, SUBSCRIPTION_LIFETIME)).pipe(
      Effect.flatMap((renewed) =>
        sync.saveSubscription({
          ...subscription,
          expiresAt: renewed.expiresAt,
          renewedAt: Option.some(now),
        }),
      ),
      Effect.catchTag("SubscriptionGoneError", () => createSubscription(member.value, stored)),
    );
  });

  const reauthorizeSubscription = Effect.fnUntraced(function* (
    memberId: UserId,
    subscriptionId: SubscriptionId,
  ) {
    const stored = yield* sync.subscriptionOf(memberId);
    const member = yield* mailboxOf(memberId);
    const now = yield* DateTime.now;

    if (Option.isNone(stored) || stored.value.id !== subscriptionId || Option.isNone(member)) {
      return;
    }

    if (upkeptLately(stored.value, now)) {
      return;
    }

    yield* subscriptions.reauthorize(subscriptionId).pipe(
      Effect.andThen(sync.saveSubscription({ ...stored.value, renewedAt: Option.some(now) })),
      Effect.catchTag("SubscriptionGoneError", () => createSubscription(member.value, stored)),
    );
  });

  const forMember =
    (memberId: UserId) =>
    <E, R>(work: (member: MemberMailbox) => Effect.Effect<void, E, R>) =>
      Effect.flatMap(mailboxOf(memberId), (member) =>
        Option.match(member, {
          onNone: () =>
            Effect.logInfo("Calendar job skipped: not a connected Member", { memberId }),
          onSome: work,
        }),
      );

  const run = Effect.fn("CalendarSyncService.run")(function* (job: CalendarJob) {
    yield* CalendarJob.match(job, {
      EventChanged: ({ memberId, eventId }) =>
        forMember(memberId)((member) => refreshEvent(member, eventId)).pipe(
          settleSourceErrors(memberId),
        ),
      ReconcileMember: ({ memberId, horizon }) =>
        forMember(memberId)(horizon === "near" ? reconcileNear : reconcileFar).pipe(
          settleSourceErrors(memberId),
        ),
      KeepSubscription: ({ memberId }) =>
        keepSubscription(memberId).pipe(settleSubscriptionErrors(memberId)),
      ReauthorizeSubscription: ({ memberId, subscriptionId }) =>
        reauthorizeSubscription(memberId, subscriptionId).pipe(settleSubscriptionErrors(memberId)),
    });
  });

  const verified = Effect.fnUntraced(function* <
    N extends {
      readonly subscriptionId: SubscriptionId;
      readonly clientState: Redacted.Redacted<string>;
    },
  >(notices: ReadonlyArray<N>) {
    const known = yield* sync.subscriptionsById(
      Arr.dedupe(notices.map((notice) => notice.subscriptionId)),
    );

    const accepted = yield* Effect.filter(notices, (notice) =>
      Effect.map(writer.sha256(Redacted.value(notice.clientState)), (hash) =>
        known.some(
          (subscription) =>
            subscription.id === notice.subscriptionId && subscription.clientStateHash === hash,
        ),
      ),
    );

    if (accepted.length < notices.length) {
      yield* Effect.logWarning("Graph notifications dropped: unknown subscription or clientState", {
        dropped: notices.length - accepted.length,
      });
    }

    return accepted.flatMap((notice) =>
      Option.match(
        Arr.findFirst(known, (subscription) => subscription.id === notice.subscriptionId),
        {
          onNone: () => [],
          onSome: (subscription) => [{ notice, subscription }],
        },
      ),
    );
  });

  const queueOrLog = (queued: ReadonlyArray<CalendarJob>, message: string) =>
    queued.length === 0
      ? Effect.void
      : jobs
          .enqueue(queued)
          .pipe(
            Effect.catchTag("CalendarJobPublishError", (error) =>
              Effect.logError("Calendar jobs not queued", { message, error }),
            ),
          );

  const uniqueJobs = (queued: ReadonlyArray<CalendarJob>) =>
    Arr.dedupeWith(queued, (a, b) => JSON.stringify(a) === JSON.stringify(b));

  const acceptNotifications = Effect.fn("CalendarSyncService.acceptNotifications")(
    function* (notices: ReadonlyArray<ChangeNotice>) {
      if (notices.length === 0) {
        return;
      }

      const accepted = yield* verified(notices);

      const queued = uniqueJobs(
        accepted.map(({ notice, subscription }) =>
          Option.match(notice.eventId, {
            onNone: () =>
              CalendarJob.cases.ReconcileMember.make({
                memberId: subscription.memberId,
                horizon: "near",
              }),
            onSome: (eventId) =>
              CalendarJob.cases.EventChanged.make({ memberId: subscription.memberId, eventId }),
          }),
        ),
      );

      yield* queueOrLog(queued, "change notifications");
    },
    Effect.catchCause((cause) => Effect.logError("Change notifications not accepted", cause)),
  );

  const acceptLifecycle = Effect.fn("CalendarSyncService.acceptLifecycle")(
    function* (notices: ReadonlyArray<LifecycleNotice>) {
      if (notices.length === 0) {
        return;
      }

      const accepted = yield* verified(notices);
      const queued: Array<CalendarJob> = [];

      for (const { notice, subscription } of accepted) {
        const memberId = subscription.memberId;

        yield* Effect.logInfo("Graph lifecycle notification", {
          memberId,
          subscriptionId: subscription.id,
          event: notice.event,
        });

        if (notice.event === "missed") {
          queued.push(
            CalendarJob.cases.ReconcileMember.make({ memberId, horizon: "near" }),
            CalendarJob.cases.ReconcileMember.make({ memberId, horizon: "far" }),
          );
        } else if (notice.event === "subscription_removed") {
          yield* sync.removeSubscription(subscription.id);
          queued.push(
            CalendarJob.cases.KeepSubscription.make({ memberId }),
            CalendarJob.cases.ReconcileMember.make({ memberId, horizon: "far" }),
          );
        } else {
          queued.push(
            CalendarJob.cases.ReauthorizeSubscription.make({
              memberId,
              subscriptionId: subscription.id,
            }),
          );
        }
      }

      yield* queueOrLog(uniqueJobs(queued), "lifecycle notifications");
    },
    Effect.catchCause((cause) => Effect.logError("Lifecycle notifications not accepted", cause)),
  );

  const subscriptionUpkeep = Effect.fnUntraced(function* (
    members: ReadonlyArray<MemberMailbox>,
    now: DateTime.Utc,
  ) {
    if (!subscriptions.enabled) {
      return [];
    }

    const stored = yield* sync.subscriptions;
    const memberIds = new Set(members.map((member) => member.memberId));

    const needing = members.flatMap((member) =>
      Option.match(
        Arr.findFirst(stored, (subscription) => subscription.memberId === member.memberId),
        { onNone: () => true, onSome: (subscription) => needsUpkeep(subscription, now) },
      )
        ? [member.memberId]
        : [],
    );

    const leavers = stored.flatMap((subscription) =>
      memberIds.has(subscription.memberId) ? [] : [subscription.memberId],
    );

    return Arr.dedupe([...needing, ...leavers]).map((memberId) =>
      CalendarJob.cases.KeepSubscription.make({ memberId }),
    );
  });

  const schedule = Effect.fn("CalendarSyncService.schedule")(
    function* (horizon: ReconciliationHorizon) {
      const now = yield* DateTime.now;
      const connected = yield* connectedMailboxes;

      if (Option.isNone(connected)) {
        return 0;
      }

      const key = scheduleRunKey(horizon, now);

      if (!(yield* sync.claimRun(key, now))) {
        return 0;
      }

      const members = connected.value;

      const reconcile = members.map((member) =>
        CalendarJob.cases.ReconcileMember.make({ memberId: member.memberId, horizon }),
      );

      const upkeep = horizon === "far" ? yield* subscriptionUpkeep(members, now) : [];
      const queued = [...reconcile, ...upkeep];

      if (queued.length > 0) {
        yield* jobs.enqueue(queued);
      }

      if (horizon === "far") {
        const forgotten = yield* events.forgetEndedBefore(DateTime.subtract(now, FORGET_AFTER));

        yield* Effect.logInfo("Old Calendar Events forgotten", { forgotten });
      }

      yield* sync.completeRun(key, yield* DateTime.now);

      return queued.length;
    },
    Effect.catchTag("CalendarJobPublishError", (error) =>
      Effect.as(Effect.logError("Calendar Reconciliation not queued", error), 0),
    ),
  );

  return { acceptNotifications, acceptLifecycle, run, schedule };
});

export class CalendarSyncService extends Context.Service<
  CalendarSyncService,
  CalendarSyncServiceApi
>()("meeting-assistant/core/calendar/CalendarSyncService") {
  static readonly layerNoDeps = Layer.effect(this, make);

  static readonly layer = (settings: OrganizationSettings) =>
    this.layerNoDeps.pipe(Layer.provide([OrganizationService.layer(settings), CopyWriter.layer]));
}

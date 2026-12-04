// @effect-diagnostics unstableApiUsage:off -- the service under test draws clientState bytes and SHA-256 from Crypto (defaults.random), and tsconfig.base.json does not list effect/Crypto in allowedUnstableApis yet.
import { assert, describe, it } from "@effect/vitest";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { Crypto, DateTime, Effect, Layer, Option, Redacted, Ref } from "effect";
import { TestClock } from "effect/testing";

import {
  EntraObjectId,
  OrganizationService,
  defaultOrganizationPolicy,
} from "../organization/index.ts";
import type { MemberRecord } from "../organization/index.ts";
import { CalendarChanges } from "./calendar-changes.ts";
import { CalendarEventStore, CopyChange } from "./calendar-event.store.ts";
import type { CalendarEventStoreApi } from "./calendar-event.store.ts";
import { DeltaCursor, GraphEventId, ICalUId, SubscriptionId } from "./calendar-event.ts";
import type { CalendarEventCopy, CalendarEventData, TimeWindow } from "./calendar-event.ts";
import { CalendarJob, CalendarJobs } from "./calendar-jobs.ts";
import type { ChangeNotice, LifecycleEvent, LifecycleNotice } from "./calendar-notices.ts";
import { CalendarSource, FetchedEvent } from "./calendar-source.ts";
import type { CalendarSourceApi, DeltaPage } from "./calendar-source.ts";
import { CalendarSubscriptions } from "./calendar-subscriptions.ts";
import type { CalendarSubscriptionsApi } from "./calendar-subscriptions.ts";
import { CalendarSyncService } from "./calendar-sync.service.ts";
import { CalendarSyncStore } from "./calendar-sync.store.ts";
import type { MemberSyncState, StoredSubscription } from "./calendar-sync.store.ts";
import {
  CalendarJobPublishError,
  CalendarSourceError,
  CalendarSubscriptionError,
  DeltaCursorExpiredError,
  SubscriptionGoneError,
} from "./calendar.errors.ts";
import { CopyWriter } from "./copy-writer.service.ts";

const CLIENT_STATE = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc";

const CLIENT_STATE_HASH = "dc4bf80c77473d130fa0de86ba4018fe98bb214005e6a5891d12ba91446f9e81";

const at = (iso: string) => DateTime.makeUnsafe(iso);

const iso = DateTime.formatIso;

const now = at("2026-12-04T09:40:00.000Z");

const objectId = (n: number) => EntraObjectId.make(`00000000-0000-4000-8000-00000000000${n}`);

const ana = { userId: UserId.make("user-ana"), mailbox: objectId(1) };

const ben = { userId: UserId.make("user-ben"), mailbox: objectId(2) };

const memberOf = (person: typeof ana): MemberRecord => ({
  userId: person.userId,
  objectId: Option.some(person.mailbox),
  name: person.userId,
  email: `${person.userId}@contoso.com`,
  addresses: [`${person.userId}@contoso.com`],
  isAdmin: false,
});

const id = (value: string) => GraphEventId.make(value);

const event = (
  graphEventId: string,
  overrides: Partial<CalendarEventData> = {},
): CalendarEventData => ({
  graphEventId: id(graphEventId),
  iCalUId: ICalUId.make(`ical-${graphEventId}`),
  kind: "single",
  seriesMasterId: Option.none(),
  subject: Option.some("Planning"),
  startsAt: at("2026-12-04T10:00:00.000Z"),
  endsAt: at("2026-12-04T11:00:00.000Z"),
  allDay: false,
  cancelled: false,
  isPrivate: false,
  organizer: Option.some({ name: "Ana", address: "user-ana@contoso.com" }),
  isOrganizer: true,
  response: "organizer",
  respondedAt: Option.none(),
  attendees: [],
  onlineMeetingUrl: Option.some("https://teams.microsoft.com/l/meetup-join/abc"),
  location: Option.none(),
  bodyUrls: [],
  lastModifiedAt: at("2026-12-04T08:00:00.000Z"),
  ...overrides,
});

const copyOf = (data: CalendarEventData, memberId = ana.userId): CalendarEventCopy => ({
  ...data,
  memberId,
});

const describeChange = CopyChange.match({
  Upsert: ({ event: data }) =>
    `upsert ${data.graphEventId} ${iso(data.startsAt)} ${Option.getOrElse(data.subject, () => "(no subject)")}`,
  Remove: ({ graphEventId }) => `remove ${graphEventId}`,
});

const iCalUIdOf = CopyChange.match({
  Upsert: ({ event: data }) => [data.iCalUId],
  Remove: () => [],
});

const subscription = (overrides: Partial<StoredSubscription> = {}): StoredSubscription => ({
  id: SubscriptionId.make("subscription-ana"),
  memberId: ana.userId,
  clientStateHash: CLIENT_STATE_HASH,
  expiresAt: at("2026-12-09T09:40:00.000Z"),
  createdAt: at("2026-12-02T09:40:00.000Z"),
  renewedAt: Option.none(),
  ...overrides,
});

const state = (overrides: Partial<MemberSyncState> = {}): MemberSyncState => ({
  memberId: ana.userId,
  version: 3,
  deltaWindowStart: Option.none(),
  deltaCursor: Option.none(),
  nearReconciledAt: Option.none(),
  farReconciledAt: Option.none(),
  failure: Option.none(),
  ...overrides,
});

const SevensCrypto = Layer.succeed(
  Crypto.Crypto,
  Crypto.make({
    randomBytes: (size) => new Uint8Array(size).fill(7),
    digest: (algorithm, data) =>
      Effect.promise(() => crypto.subtle.digest(algorithm, new Uint8Array(data))).pipe(
        Effect.map((digest) => new Uint8Array(digest)),
      ),
  }),
);

const unexpected = (what: string) => Effect.die(`the test did not expect ${what}`);

interface Script {
  readonly connected?: boolean;
  readonly members?: ReadonlyArray<MemberRecord>;
  readonly source?: Partial<CalendarSourceApi>;
  readonly subscriptions?: (recorded: Recorded) => Partial<CalendarSubscriptionsApi>;
  readonly storedIn?: ReadonlyArray<CalendarEventCopy>;
  readonly storedOfSeries?: ReadonlyArray<CalendarEventCopy>;
  readonly storedSubscriptions?: ReadonlyArray<StoredSubscription>;
  readonly states?: ReadonlyArray<MemberSyncState>;
  readonly claims?: boolean;
  readonly enqueue?: (
    jobs: ReadonlyArray<CalendarJob>,
  ) => Effect.Effect<void, CalendarJobPublishError>;
}

interface Applied {
  readonly memberId: UserId;
  readonly changes: ReadonlyArray<string>;
}

interface Recorded {
  readonly applied: Ref.Ref<ReadonlyArray<Applied>>;
  readonly published: Ref.Ref<ReadonlyArray<ReadonlyArray<ICalUId>>>;
  readonly queued: Ref.Ref<ReadonlyArray<CalendarJob>>;
  readonly savedStates: Ref.Ref<ReadonlyArray<MemberSyncState>>;
  readonly savedSubscriptions: Ref.Ref<ReadonlyArray<StoredSubscription>>;
  readonly removedSubscriptions: Ref.Ref<ReadonlyArray<SubscriptionId>>;
  readonly graph: Ref.Ref<ReadonlyArray<string>>;
  readonly forgotBefore: Ref.Ref<ReadonlyArray<string>>;
}

const withSync = <A, E>(
  script: Script,
  test: (sync: CalendarSyncService["Service"], recorded: Recorded) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(now));

    const recorded: Recorded = {
      applied: yield* Ref.make<ReadonlyArray<Applied>>([]),
      published: yield* Ref.make<ReadonlyArray<ReadonlyArray<ICalUId>>>([]),
      queued: yield* Ref.make<ReadonlyArray<CalendarJob>>([]),
      savedStates: yield* Ref.make<ReadonlyArray<MemberSyncState>>([]),
      savedSubscriptions: yield* Ref.make<ReadonlyArray<StoredSubscription>>([]),
      removedSubscriptions: yield* Ref.make<ReadonlyArray<SubscriptionId>>([]),
      graph: yield* Ref.make<ReadonlyArray<string>>([]),
      forgotBefore: yield* Ref.make<ReadonlyArray<string>>([]),
    };

    const storedSubscriptions = script.storedSubscriptions ?? [];

    const store: Partial<CalendarEventStoreApi> = {
      apply: (memberId, changes) =>
        Effect.as(
          Ref.update(recorded.applied, (all) => [
            ...all,
            { memberId, changes: changes.map(describeChange) },
          ]),
          [...new Set(changes.flatMap(iCalUIdOf))],
        ),
      storedIn: () => Effect.succeed(script.storedIn ?? []),
      storedOfSeries: () => Effect.succeed(script.storedOfSeries ?? []),
      forgetEndedBefore: (before) =>
        Effect.as(
          Ref.update(recorded.forgotBefore, (all) => [...all, iso(before)]),
          0,
        ),
    };

    const layer = CalendarSyncService.layerNoDeps.pipe(
      Layer.provide(CopyWriter.layer),
      Layer.provide([
        Layer.mock(OrganizationService, {
          snapshot: Effect.succeed({
            version: 1,
            policy: defaultOrganizationPolicy,
            connection:
              (script.connected ?? true)
                ? Option.some({ connectedAt: at("2026-12-01T00:00:00.000Z") })
                : Option.none(),
            members: script.members ?? [memberOf(ana), memberOf(ben)],
          }),
        }),
        Layer.mock(CalendarSource, {
          getEvent: () => unexpected("a fetch by id"),
          listWindow: () => unexpected("a calendarView read"),
          listOccurrences: () => unexpected("an instances read"),
          readChanges: () => unexpected("a delta read"),
          ...script.source,
        }),
        Layer.succeed(CalendarSubscriptions, {
          enabled: true,
          create: () => unexpected("a subscription create"),
          renew: () => unexpected("a subscription renewal"),
          reauthorize: () => unexpected("a reauthorization"),
          remove: (subscriptionId) =>
            Ref.update(recorded.graph, (all) => [...all, `remove ${subscriptionId}`]),
          ...script.subscriptions?.(recorded),
        }),
        Layer.mock(CalendarEventStore, store),
        Layer.mock(CalendarSyncStore, {
          subscriptions: Effect.succeed(storedSubscriptions),
          subscriptionsById: (ids) =>
            Effect.succeed(storedSubscriptions.filter((stored) => ids.includes(stored.id))),
          subscriptionOf: (memberId) =>
            Effect.succeed(
              Option.fromNullishOr(
                storedSubscriptions.find((stored) => stored.memberId === memberId),
              ),
            ),
          saveSubscription: (saved) =>
            Ref.update(recorded.savedSubscriptions, (all) => [...all, saved]),
          removeSubscription: (removed) =>
            Ref.update(recorded.removedSubscriptions, (all) => [...all, removed]),
          statesOf: (memberIds) =>
            Effect.succeed(
              (script.states ?? []).filter((saved) => memberIds.includes(saved.memberId)),
            ),
          saveState: (saved) =>
            Effect.as(
              Ref.update(recorded.savedStates, (all) => [...all, saved]),
              "saved" as const,
            ),
          claimRun: () => Effect.succeed(script.claims ?? true),
          completeRun: () => Effect.void,
        }),
        Layer.succeed(CalendarJobs, {
          enqueue:
            script.enqueue ?? ((jobs) => Ref.update(recorded.queued, (all) => [...all, ...jobs])),
        }),
        Layer.succeed(CalendarChanges, {
          publish: (iCalUIds) => Ref.update(recorded.published, (all) => [...all, iCalUIds]),
        }),
        SevensCrypto,
      ]),
    );

    return yield* CalendarSyncService.pipe(
      Effect.flatMap((sync) => test(sync, recorded)),
      Effect.provide(layer),
    );
  });

const found = (data: CalendarEventData) =>
  Effect.succeed(FetchedEvent.cases.Found.make({ event: data }));

const notFound = Effect.succeed(FetchedEvent.cases.NotFound.make({}));

const byId =
  (answers: Record<string, Effect.Effect<FetchedEvent, CalendarSourceError>>) =>
  (_mailbox: EntraObjectId, graphEventId: GraphEventId) =>
    answers[graphEventId] ?? Effect.die(`unexpected fetch of ${graphEventId}`);

const changeNotice = (
  eventId: string,
  clientState = CLIENT_STATE,
  subscriptionId = "subscription-ana",
): ChangeNotice => ({
  subscriptionId: SubscriptionId.make(subscriptionId),
  clientState: Redacted.make(clientState),
  eventId: Option.some(id(eventId)),
});

const lifecycleNotice = (event: LifecycleEvent): LifecycleNotice => ({
  subscriptionId: SubscriptionId.make("subscription-ana"),
  clientState: Redacted.make(CLIENT_STATE),
  event,
});

const eventChanged = (eventId: string, memberId = ana.userId) =>
  CalendarJob.cases.EventChanged.make({ memberId, eventId: id(eventId) });

const reconcile = (horizon: "near" | "far", memberId = ana.userId) =>
  CalendarJob.cases.ReconcileMember.make({ memberId, horizon });

const keep = (memberId = ana.userId) => CalendarJob.cases.KeepSubscription.make({ memberId });

const page = (overrides: Partial<DeltaPage> = {}): DeltaPage => ({
  changed: [],
  removed: [],
  cursor: DeltaCursor.make("cursor-next"),
  fullListing: false,
  ...overrides,
});

const windowOf = (window: TimeWindow) => `${iso(window.from)}..${iso(window.to)}`;

describe("CalendarSyncService.acceptNotifications", () => {
  it.effect("queues one fetch per changed copy and drops forged or unknown notifications", () =>
    withSync(
      {
        storedSubscriptions: [
          subscription(),
          subscription({ id: SubscriptionId.make("subscription-ben"), memberId: ben.userId }),
        ],
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.acceptNotifications([
            changeNotice("event-1"),
            changeNotice("event-1"),
            changeNotice("event-2", CLIENT_STATE, "subscription-ben"),
            changeNotice("event-3", "forged"),
            changeNotice("event-4", CLIENT_STATE, "subscription-unknown"),
          ]);

          assert.deepStrictEqual(yield* Ref.get(recorded.queued), [
            eventChanged("event-1"),
            eventChanged("event-2", ben.userId),
          ]);
        }),
    ),
  );

  it.effect("answers Graph even when the queue refuses the jobs", () =>
    withSync(
      {
        storedSubscriptions: [subscription()],
        enqueue: () => Effect.fail(new CalendarJobPublishError({ cause: "queue down" })),
      },
      (sync) => sync.acceptNotifications([changeNotice("event-1")]),
    ),
  );
});

describe("CalendarSyncService.acceptLifecycle", () => {
  it.effect("reads the whole calendar again after missed notifications", () =>
    withSync({ storedSubscriptions: [subscription()] }, (sync, recorded) =>
      Effect.gen(function* () {
        yield* sync.acceptLifecycle([lifecycleNotice("missed")]);

        assert.deepStrictEqual(yield* Ref.get(recorded.queued), [
          reconcile("near"),
          reconcile("far"),
        ]);
      }),
    ),
  );

  it.effect("forgets a removed Graph Subscription and asks for a new one and a full read", () =>
    withSync({ storedSubscriptions: [subscription()] }, (sync, recorded) =>
      Effect.gen(function* () {
        yield* sync.acceptLifecycle([lifecycleNotice("subscription_removed")]);

        assert.deepStrictEqual(yield* Ref.get(recorded.removedSubscriptions), [
          SubscriptionId.make("subscription-ana"),
        ]);
        assert.deepStrictEqual(yield* Ref.get(recorded.queued), [keep(), reconcile("far")]);
      }),
    ),
  );

  it.effect("asks to reauthorize when Graph requires it", () =>
    withSync({ storedSubscriptions: [subscription()] }, (sync, recorded) =>
      Effect.gen(function* () {
        yield* sync.acceptLifecycle([lifecycleNotice("reauthorization_required")]);

        assert.deepStrictEqual(yield* Ref.get(recorded.queued), [
          CalendarJob.cases.ReauthorizeSubscription.make({
            memberId: ana.userId,
            subscriptionId: SubscriptionId.make("subscription-ana"),
          }),
        ]);
      }),
    ),
  );

  it.effect("ignores a lifecycle notification with the wrong clientState", () =>
    withSync({ storedSubscriptions: [subscription()] }, (sync, recorded) =>
      Effect.gen(function* () {
        yield* sync.acceptLifecycle([
          { ...lifecycleNotice("subscription_removed"), clientState: Redacted.make("forged") },
        ]);

        assert.deepStrictEqual(yield* Ref.get(recorded.queued), []);
        assert.deepStrictEqual(yield* Ref.get(recorded.removedSubscriptions), []);
      }),
    ),
  );
});

describe("CalendarSyncService.run EventChanged", () => {
  it.effect("stores the copy fetched fresh and rings the doorbell", () =>
    withSync(
      {
        source: {
          getEvent: byId({
            "event-1": found(event("event-1", { startsAt: at("2026-12-04T10:30:00.000Z") })),
          }),
        },
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(eventChanged("event-1"));

          assert.deepStrictEqual(yield* Ref.get(recorded.applied), [
            {
              memberId: ana.userId,
              changes: ["upsert event-1 2026-12-04T10:30:00.000Z Planning"],
            },
          ]);
          assert.deepStrictEqual(yield* Ref.get(recorded.published), [
            [ICalUId.make("ical-event-1")],
          ]);
        }),
    ),
  );

  it.effect("stores a Private event without its subject", () =>
    withSync(
      { source: { getEvent: byId({ "event-1": found(event("event-1", { isPrivate: true })) }) } },
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(eventChanged("event-1"));

          assert.deepStrictEqual((yield* Ref.get(recorded.applied))[0]?.changes, [
            "upsert event-1 2026-12-04T10:00:00.000Z (no subject)",
          ]);
        }),
    ),
  );

  it.effect("removes a copy Graph no longer has, and checks the occurrences of a lost Series", () =>
    withSync(
      {
        storedOfSeries: [copyOf(event("occurrence-1", { kind: "occurrence" }))],
        source: { getEvent: byId({ "master-1": notFound, "occurrence-1": notFound }) },
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(eventChanged("master-1"));

          assert.deepStrictEqual((yield* Ref.get(recorded.applied))[0]?.changes, [
            "remove master-1",
            "remove occurrence-1",
          ]);
          assert.deepStrictEqual(yield* Ref.get(recorded.published), []);
        }),
    ),
  );

  it.effect(
    "refreshes the occurrences of a changed Series and fetches the ones it no longer lists",
    () =>
      withSync(
        {
          storedOfSeries: [
            copyOf(event("occurrence-1", { kind: "occurrence" })),
            copyOf(event("occurrence-9", { kind: "occurrence" })),
          ],
          source: {
            getEvent: byId({
              "master-1": Effect.succeed(
                FetchedEvent.cases.SeriesMaster.make({ id: id("master-1") }),
              ),
              "occurrence-9": found(
                event("occurrence-9", {
                  kind: "exception",
                  startsAt: at("2026-12-30T10:00:00.000Z"),
                }),
              ),
            }),
            listOccurrences: (_mailbox, _master, window) =>
              Effect.succeed(
                windowOf(window) === "2026-12-04T00:00:00.000Z..2026-12-19T00:00:00.000Z"
                  ? [event("occurrence-1", { kind: "occurrence" })]
                  : [],
              ),
          },
        },
        (sync, recorded) =>
          Effect.gen(function* () {
            yield* sync.run(eventChanged("master-1"));

            assert.deepStrictEqual((yield* Ref.get(recorded.applied))[0]?.changes, [
              "upsert occurrence-1 2026-12-04T10:00:00.000Z Planning",
              "upsert occurrence-9 2026-12-30T10:00:00.000Z Planning",
            ]);
          }),
      ),
  );

  it.effect("does nothing for someone who is no longer a Member", () =>
    withSync({ members: [memberOf(ben)] }, (sync, recorded) =>
      Effect.gen(function* () {
        yield* sync.run(eventChanged("event-1"));

        assert.deepStrictEqual(yield* Ref.get(recorded.applied), []);
      }),
    ),
  );

  it.effect("does nothing before the Organization is connected", () =>
    withSync({ connected: false }, (sync, recorded) =>
      Effect.gen(function* () {
        yield* sync.run(eventChanged("event-1"));

        assert.deepStrictEqual(yield* Ref.get(recorded.applied), []);
      }),
    ),
  );

  it.effect("asks the queue to retry when Graph is unavailable", () =>
    withSync(
      {
        source: {
          getEvent: () =>
            Effect.fail(
              new CalendarSourceError({
                mailbox: ana.mailbox,
                reason: "unavailable",
                retryable: true,
                cause: "503",
              }),
            ),
        },
      },
      (sync) =>
        Effect.gen(function* () {
          const error = yield* sync.run(eventChanged("event-1")).pipe(Effect.flip);

          assert.strictEqual(error._tag, "CalendarJobRetryableError");
          assert.strictEqual(error.memberId, ana.userId);
        }),
    ),
  );

  it.effect("records a mailbox Graph cannot read and finishes the job", () =>
    withSync(
      {
        states: [state()],
        source: {
          getEvent: () =>
            Effect.fail(
              new CalendarSourceError({
                mailbox: ana.mailbox,
                reason: "no_mailbox",
                retryable: false,
                cause: "404 MailboxNotEnabledForRESTAPI",
              }),
            ),
        },
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(eventChanged("event-1"));

          assert.deepStrictEqual(
            (yield* Ref.get(recorded.savedStates)).map((saved) => saved.failure),
            [Option.some({ since: now, detail: "This person has no Exchange mailbox." })],
          );
        }),
    ),
  );
});

describe("CalendarSyncService.run ReconcileMember near", () => {
  it.effect("finds changes whose notifications were lost, a move earlier included", () =>
    withSync(
      {
        states: [state({ failure: Option.some({ since: now, detail: "old failure" }) })],
        storedIn: [
          copyOf(event("event-1")),
          copyOf(event("event-moved")),
          copyOf(event("event-deleted")),
        ],
        source: {
          listWindow: (_mailbox, window) =>
            Effect.succeed(
              windowOf(window) === "2026-12-04T09:25:00.000Z..2026-12-04T11:40:00.000Z"
                ? [
                    event("event-1", { startsAt: at("2026-12-04T09:30:00.000Z") }),
                    event("event-new"),
                  ]
                : [],
            ),
          getEvent: byId({
            "event-moved": found(
              event("event-moved", { startsAt: at("2026-12-05T10:00:00.000Z") }),
            ),
            "event-deleted": notFound,
          }),
        },
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(reconcile("near"));

          assert.deepStrictEqual((yield* Ref.get(recorded.applied))[0]?.changes, [
            "upsert event-1 2026-12-04T09:30:00.000Z Planning",
            "upsert event-new 2026-12-04T10:00:00.000Z Planning",
            "upsert event-moved 2026-12-05T10:00:00.000Z Planning",
            "remove event-deleted",
          ]);

          const [saved] = yield* Ref.get(recorded.savedStates);

          assert.deepStrictEqual(saved?.nearReconciledAt, Option.some(now));
          assert.deepStrictEqual(saved?.failure, Option.none());
        }),
    ),
  );
});

describe("CalendarSyncService.run ReconcileMember far", () => {
  const today = "2026-12-04T00:00:00.000Z..2026-12-19T00:00:00.000Z";

  it.effect(
    "lists the 15-day window, fetches stored copies it missed and keeps the delta link",
    () =>
      withSync(
        {
          storedIn: [copyOf(event("event-1")), copyOf(event("event-gone"))],
          source: {
            readChanges: (_mailbox, window, cursor) =>
              Effect.succeed(
                windowOf(window) === today && Option.isNone(cursor)
                  ? page({ changed: [event("event-1")], fullListing: true })
                  : page(),
              ),
            getEvent: byId({ "event-gone": notFound }),
          },
        },
        (sync, recorded) =>
          Effect.gen(function* () {
            yield* sync.run(reconcile("far"));

            assert.deepStrictEqual((yield* Ref.get(recorded.applied))[0]?.changes, [
              "upsert event-1 2026-12-04T10:00:00.000Z Planning",
              "remove event-gone",
            ]);

            const [saved] = yield* Ref.get(recorded.savedStates);

            assert.deepStrictEqual(
              saved?.deltaCursor,
              Option.some(DeltaCursor.make("cursor-next")),
            );
            assert.deepStrictEqual(
              Option.map(saved?.deltaWindowStart ?? Option.none(), iso),
              Option.some("2026-12-04T00:00:00.000Z"),
            );
            assert.deepStrictEqual(saved?.farReconciledAt, Option.some(now));
          }),
      ),
  );

  it.effect("fetches a Removed event by id and keeps it when it only moved out of the window", () =>
    withSync(
      {
        states: [
          state({
            deltaWindowStart: Option.some(at("2026-12-04T00:00:00.000Z")),
            deltaCursor: Option.some(DeltaCursor.make("cursor-1")),
          }),
        ],
        source: {
          readChanges: (_mailbox, _window, cursor) =>
            Effect.succeed(
              Option.contains(cursor, DeltaCursor.make("cursor-1"))
                ? page({ removed: [id("event-moved")] })
                : page(),
            ),
          getEvent: byId({
            "event-moved": found(
              event("event-moved", { startsAt: at("2026-12-28T10:00:00.000Z") }),
            ),
          }),
        },
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(reconcile("far"));

          assert.deepStrictEqual((yield* Ref.get(recorded.applied))[0]?.changes, [
            "upsert event-moved 2026-12-28T10:00:00.000Z Planning",
          ]);
        }),
    ),
  );

  it.effect("drops yesterday's delta link and reads the new day's window from scratch", () =>
    withSync(
      {
        states: [
          state({
            deltaWindowStart: Option.some(at("2026-12-03T00:00:00.000Z")),
            deltaCursor: Option.some(DeltaCursor.make("cursor-yesterday")),
          }),
        ],
        source: {
          readChanges: (_mailbox, window, cursor) =>
            windowOf(window) === today && Option.isNone(cursor)
              ? Effect.succeed(page({ fullListing: true }))
              : Effect.die("read with yesterday's delta link"),
        },
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(reconcile("far"));

          assert.deepStrictEqual(
            (yield* Ref.get(recorded.savedStates)).map((saved) => [
              saved.deltaCursor,
              saved.version,
            ]),
            [[Option.some(DeltaCursor.make("cursor-next")), 3]],
          );
        }),
    ),
  );

  it.effect("starts over when Graph says the delta link expired", () =>
    withSync(
      {
        states: [
          state({
            deltaWindowStart: Option.some(at("2026-12-04T00:00:00.000Z")),
            deltaCursor: Option.some(DeltaCursor.make("cursor-stale")),
          }),
        ],
        source: {
          readChanges: (mailbox, _window, cursor) =>
            Option.isSome(cursor)
              ? Effect.fail(new DeltaCursorExpiredError({ mailbox }))
              : Effect.succeed(page({ changed: [event("event-1")], fullListing: true })),
        },
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(reconcile("far"));

          assert.deepStrictEqual((yield* Ref.get(recorded.applied))[0]?.changes, [
            "upsert event-1 2026-12-04T10:00:00.000Z Planning",
          ]);
          assert.deepStrictEqual(
            (yield* Ref.get(recorded.savedStates)).map((saved) => saved.deltaCursor),
            [Option.some(DeltaCursor.make("cursor-next"))],
          );
        }),
    ),
  );
});

const createdBy =
  (recorded: Recorded) =>
  (mailbox: EntraObjectId, clientState: Redacted.Redacted<string>, expiresAt: DateTime.Utc) =>
    Effect.as(
      Ref.update(recorded.graph, (all) => [
        ...all,
        `create ${mailbox} ${Redacted.value(clientState)} ${iso(expiresAt)}`,
      ]),
      { id: SubscriptionId.make("subscription-new"), expiresAt },
    );

const withKeep = <A, E>(
  script: Script,
  subscriptions: (recorded: Recorded) => Partial<CalendarSubscriptionsApi>,
  test: (sync: CalendarSyncService["Service"], recorded: Recorded) => Effect.Effect<A, E>,
) => withSync({ ...script, subscriptions }, test);

describe("CalendarSyncService.run KeepSubscription", () => {
  it.effect("subscribes a Member with a fresh clientState stored only as its hash", () =>
    withKeep(
      {},
      (recorded) => ({ create: createdBy(recorded) }),
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(keep());

          assert.deepStrictEqual(yield* Ref.get(recorded.graph), [
            `create ${ana.mailbox} ${CLIENT_STATE} 2026-12-11T05:40:00.000Z`,
          ]);
          assert.deepStrictEqual(yield* Ref.get(recorded.savedSubscriptions), [
            {
              id: SubscriptionId.make("subscription-new"),
              memberId: ana.userId,
              clientStateHash: CLIENT_STATE_HASH,
              expiresAt: at("2026-12-11T05:40:00.000Z"),
              createdAt: now,
              renewedAt: Option.none(),
            },
          ]);
        }),
    ),
  );

  it.effect("leaves a Graph Subscription alone while it has more than two days left", () =>
    withKeep(
      { storedSubscriptions: [subscription()] },
      () => ({}),
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(keep());

          assert.deepStrictEqual(yield* Ref.get(recorded.savedSubscriptions), []);
        }),
    ),
  );

  it.effect("renews a Graph Subscription that expires within two days", () =>
    withKeep(
      { storedSubscriptions: [subscription({ expiresAt: at("2026-12-06T09:00:00.000Z") })] },
      () => ({
        renew: (subscriptionId, expiresAt) => Effect.succeed({ id: subscriptionId, expiresAt }),
      }),
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(keep());

          assert.deepStrictEqual(
            (yield* Ref.get(recorded.savedSubscriptions)).map((saved) => [
              iso(saved.expiresAt),
              Option.map(saved.renewedAt, iso),
            ]),
            [["2026-12-11T05:40:00.000Z", Option.some(iso(now))]],
          );
        }),
    ),
  );

  it.effect("does not renew again within ten minutes of the last renewal in any isolate", () =>
    withKeep(
      {
        storedSubscriptions: [
          subscription({
            expiresAt: at("2026-12-06T09:00:00.000Z"),
            renewedAt: Option.some(at("2026-12-04T09:35:00.000Z")),
          }),
        ],
      },
      () => ({}),
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(keep());

          assert.deepStrictEqual(yield* Ref.get(recorded.savedSubscriptions), []);
        }),
    ),
  );

  it.effect("creates a new Graph Subscription when the old one is gone at renewal", () =>
    withKeep(
      { storedSubscriptions: [subscription({ expiresAt: at("2026-12-05T09:00:00.000Z") })] },
      (recorded) => ({
        renew: (subscriptionId) => Effect.fail(new SubscriptionGoneError({ subscriptionId })),
        create: createdBy(recorded),
      }),
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(keep());

          assert.deepStrictEqual(yield* Ref.get(recorded.removedSubscriptions), [
            SubscriptionId.make("subscription-ana"),
          ]);
          assert.deepStrictEqual(
            (yield* Ref.get(recorded.savedSubscriptions)).map((saved) => saved.id),
            [SubscriptionId.make("subscription-new")],
          );
        }),
    ),
  );

  it.effect("creates a new Graph Subscription when the stored one has expired", () =>
    withKeep(
      { storedSubscriptions: [subscription({ expiresAt: at("2026-12-04T09:00:00.000Z") })] },
      (recorded) => ({ create: createdBy(recorded) }),
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(keep());

          assert.deepStrictEqual(
            (yield* Ref.get(recorded.savedSubscriptions)).map((saved) => saved.id),
            [SubscriptionId.make("subscription-new")],
          );
        }),
    ),
  );

  it.effect("removes the Graph Subscription of someone who left", () =>
    withKeep(
      { members: [memberOf(ben)], storedSubscriptions: [subscription()] },
      () => ({}),
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(keep());

          assert.deepStrictEqual(yield* Ref.get(recorded.graph), ["remove subscription-ana"]);
          assert.deepStrictEqual(yield* Ref.get(recorded.removedSubscriptions), [
            SubscriptionId.make("subscription-ana"),
          ]);
        }),
    ),
  );

  it.effect("keeps nothing when Graph Subscriptions are turned off", () =>
    withKeep(
      {},
      () => ({ enabled: false }),
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(keep());

          assert.deepStrictEqual(yield* Ref.get(recorded.savedSubscriptions), []);
        }),
    ),
  );

  it.effect("asks the queue to retry when Graph cannot create the subscription for now", () =>
    withKeep(
      {},
      () => ({
        create: () =>
          Effect.fail(
            new CalendarSubscriptionError({ operation: "create", retryable: true, cause: "503" }),
          ),
      }),
      (sync) =>
        Effect.gen(function* () {
          const error = yield* sync.run(keep()).pipe(Effect.flip);

          assert.strictEqual(error._tag, "CalendarJobRetryableError");
        }),
    ),
  );
});

describe("CalendarSyncService.run ReauthorizeSubscription", () => {
  const reauthorize = (subscriptionId = "subscription-ana") =>
    CalendarJob.cases.ReauthorizeSubscription.make({
      memberId: ana.userId,
      subscriptionId: SubscriptionId.make(subscriptionId),
    });

  it.effect("reauthorizes the Member's Graph Subscription", () =>
    withKeep(
      { storedSubscriptions: [subscription()] },
      (recorded) => ({
        reauthorize: (subscriptionId) =>
          Ref.update(recorded.graph, (all) => [...all, `reauthorize ${subscriptionId}`]),
      }),
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(reauthorize());

          assert.deepStrictEqual(yield* Ref.get(recorded.graph), ["reauthorize subscription-ana"]);
          assert.deepStrictEqual(
            (yield* Ref.get(recorded.savedSubscriptions)).map((saved) => saved.renewedAt),
            [Option.some(now)],
          );
        }),
    ),
  );

  it.effect("ignores a request for a Graph Subscription that was replaced", () =>
    withKeep(
      { storedSubscriptions: [subscription()] },
      () => ({}),
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(reauthorize("subscription-old"));

          assert.deepStrictEqual(yield* Ref.get(recorded.savedSubscriptions), []);
        }),
    ),
  );

  it.effect("creates a new Graph Subscription when the old one is gone", () =>
    withKeep(
      { storedSubscriptions: [subscription()] },
      (recorded) => ({
        reauthorize: (subscriptionId) => Effect.fail(new SubscriptionGoneError({ subscriptionId })),
        create: createdBy(recorded),
      }),
      (sync, recorded) =>
        Effect.gen(function* () {
          yield* sync.run(reauthorize());

          assert.deepStrictEqual(
            (yield* Ref.get(recorded.savedSubscriptions)).map((saved) => saved.id),
            [SubscriptionId.make("subscription-new")],
          );
        }),
    ),
  );
});

describe("CalendarSyncService.schedule", () => {
  it.effect("queues nothing before the Organization is connected", () =>
    withSync({ connected: false }, (sync, recorded) =>
      Effect.gen(function* () {
        assert.strictEqual(yield* sync.schedule("near"), 0);
        assert.deepStrictEqual(yield* Ref.get(recorded.queued), []);
      }),
    ),
  );

  it.effect("queues near Reconciliation for every Member whose mailbox is known", () =>
    withSync(
      {
        members: [
          memberOf(ana),
          memberOf(ben),
          { ...memberOf(ben), userId: UserId.make("user-new"), objectId: Option.none() },
        ],
      },
      (sync, recorded) =>
        Effect.gen(function* () {
          assert.strictEqual(yield* sync.schedule("near"), 2);
          assert.deepStrictEqual(yield* Ref.get(recorded.queued), [
            reconcile("near"),
            reconcile("near", ben.userId),
          ]);
        }),
    ),
  );

  it.effect("runs a period once", () =>
    withSync({ claims: false }, (sync, recorded) =>
      Effect.gen(function* () {
        assert.strictEqual(yield* sync.schedule("near"), 0);
        assert.deepStrictEqual(yield* Ref.get(recorded.queued), []);
      }),
    ),
  );

  it.effect(
    "queues far Reconciliation, the subscriptions that need upkeep and forgets old copies",
    () =>
      withSync(
        {
          storedSubscriptions: [
            subscription({ expiresAt: at("2026-12-10T00:00:00.000Z") }),
            subscription({
              id: SubscriptionId.make("subscription-left"),
              memberId: UserId.make("user-left"),
            }),
          ],
        },
        (sync, recorded) =>
          Effect.gen(function* () {
            assert.strictEqual(yield* sync.schedule("far"), 4);
            assert.deepStrictEqual(yield* Ref.get(recorded.queued), [
              reconcile("far"),
              reconcile("far", ben.userId),
              keep(ben.userId),
              keep(UserId.make("user-left")),
            ]);
            assert.deepStrictEqual(yield* Ref.get(recorded.forgotBefore), [
              "2026-11-27T09:40:00.000Z",
            ]);
          }),
      ),
  );
});

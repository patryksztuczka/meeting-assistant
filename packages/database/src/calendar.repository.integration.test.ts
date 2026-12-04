// @effect-diagnostics unstableApiUsage:off -- the Calendar sync suite hashes copies with SHA-256 from Crypto (defaults.random), and tsconfig.base.json does not list effect/Crypto in allowedUnstableApis yet.
import { assert, describe, layer } from "@effect/vitest";
import {
  CalendarChanges,
  CalendarEventStore,
  CalendarJob,
  CalendarJobs,
  CalendarSource,
  CalendarSubscriptions,
  CalendarSyncService,
  CalendarSyncStore,
  CopyChange,
  DeltaCursor,
  FetchedEvent,
  GraphEventId,
  ICalUId,
  SubscriptionId,
} from "@meeting-assistant/core/calendar";
import type {
  CalendarEventData,
  DeltaPage,
  MemberSyncState,
  TimeWindow,
} from "@meeting-assistant/core/calendar";
import { EntraObjectId } from "@meeting-assistant/core/organization";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { Array as Arr, Crypto, DateTime, Effect, Layer, Option } from "effect";
import { SqlClient } from "effect/sql";

import { CalendarRepositoryLayer } from "./calendar.repository.ts";
import { OrganizationRepositoryLayer } from "./organization.repository.ts";
import { PgTestLayer } from "./testing/pg-test.ts";

const CONCURRENT_MEMBERS = 6;

const at = (iso: string) => DateTime.makeUnsafe(iso);

const now = at("2026-12-04T08:00:00.000Z");

const memberId = (n: number) => UserId.make(`user-${n}`);

const ana = memberId(1);

const ben = memberId(2);

let counter = 0;

const fresh = () => {
  counter += 1;
  const n = counter;

  return {
    iCalUId: ICalUId.make(`ical-${n}`),
    id: (member: UserId) => GraphEventId.make(`event-${n}-${member}`),
  };
};

const event = (overrides: Partial<CalendarEventData> = {}): CalendarEventData => ({
  graphEventId: GraphEventId.make("event-default"),
  iCalUId: ICalUId.make("ical-default"),
  kind: "single",
  seriesMasterId: Option.none(),
  subject: Option.some("Planning"),
  startsAt: at("2026-12-04T10:00:00.000Z"),
  endsAt: at("2026-12-04T11:00:00.000Z"),
  allDay: false,
  cancelled: false,
  isPrivate: false,
  organizer: Option.some({ name: "Ana", address: "ana@contoso.com" }),
  isOrganizer: false,
  response: "accepted",
  respondedAt: Option.some(at("2026-12-03T09:00:00.000Z")),
  attendees: [
    {
      name: "Ben",
      address: "ben@contoso.com",
      kind: "required",
      response: "accepted",
      respondedAt: Option.some(at("2026-12-03T09:00:00.000Z")),
    },
  ],
  onlineMeetingUrl: Option.some("https://teams.microsoft.com/l/meetup-join/abc"),
  location: Option.some("Microsoft Teams Meeting"),
  bodyUrls: ["https://teams.microsoft.com/l/meetup-join/abc"],
  lastModifiedAt: at("2026-12-04T07:00:00.000Z"),
  ...overrides,
});

const upsert = (data: CalendarEventData, contentHash: string) =>
  CopyChange.cases.Upsert.make({ event: data, contentHash });

const remove = (graphEventId: GraphEventId) => CopyChange.cases.Remove.make({ graphEventId });

const minutesAfter = (time: DateTime.Utc, minutes: number) => DateTime.add(time, { minutes });

const seedUsers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* Effect.forEach(
    Arr.range(1, CONCURRENT_MEMBERS + 2),
    (n) => sql`
      insert into "users" ("id", "name", "email", "emailVerified")
      values (${memberId(n)}, ${`Person ${n}`}, ${`person${n}@contoso.com`}, true)
    `,
    { discard: true },
  );
});

const CalendarStoresOnPostgres = CalendarRepositoryLayer.pipe(
  Layer.provideMerge(Layer.effectDiscard(seedUsers).pipe(Layer.provideMerge(PgTestLayer))),
);

const revisionOf = (iCalUId: ICalUId) =>
  Effect.gen(function* () {
    const store = yield* CalendarEventStore;
    const [group] = yield* store.groups([iCalUId]);

    return group?.revision ?? -1;
  });

const initialState = (member: UserId): MemberSyncState => ({
  memberId: member,
  version: 0,
  deltaWindowStart: Option.none(),
  deltaCursor: Option.none(),
  nearReconciledAt: Option.none(),
  farReconciledAt: Option.none(),
  failure: Option.none(),
});

describe("CalendarEventStore on Postgres", () => {
  layer(CalendarStoresOnPostgres, { excludeTestServices: true })((it) => {
    it.effect("stores a new copy and raises its group's revision once", () =>
      Effect.gen(function* () {
        const store = yield* CalendarEventStore;
        const { iCalUId, id } = fresh();
        const copy = event({ iCalUId, graphEventId: id(ana) });

        assert.deepStrictEqual(yield* store.apply(ana, [upsert(copy, "a")], now), [iCalUId]);

        const [group] = yield* store.groups([iCalUId]);

        assert.strictEqual(group?.revision, 1);
        assert.deepStrictEqual(group?.copies, [{ ...copy, memberId: ana }]);
      }),
    );

    it.effect("writes nothing for the same content again", () =>
      Effect.gen(function* () {
        const store = yield* CalendarEventStore;
        const { iCalUId, id } = fresh();
        const copy = event({ iCalUId, graphEventId: id(ana) });

        yield* store.apply(ana, [upsert(copy, "a")], now);

        assert.deepStrictEqual(yield* store.apply(ana, [upsert(copy, "a")], now), []);
        assert.deepStrictEqual(
          yield* store.apply(ana, [upsert({ ...copy, lastModifiedAt: now }, "a")], now),
          [],
        );
        assert.strictEqual(yield* revisionOf(iCalUId), 1);
      }),
    );

    it.effect("takes newer content and ignores an older fetch arriving late", () =>
      Effect.gen(function* () {
        const store = yield* CalendarEventStore;
        const { iCalUId, id } = fresh();
        const original = event({ iCalUId, graphEventId: id(ana) });

        const moved = event({
          iCalUId,
          graphEventId: id(ana),
          startsAt: at("2026-12-04T11:00:00.000Z"),
          endsAt: at("2026-12-04T12:00:00.000Z"),
          lastModifiedAt: minutesAfter(original.lastModifiedAt, 10),
        });

        yield* store.apply(ana, [upsert(original, "a")], now);

        assert.deepStrictEqual(yield* store.apply(ana, [upsert(moved, "b")], now), [iCalUId]);
        assert.deepStrictEqual(yield* store.apply(ana, [upsert(original, "a")], now), []);

        const [group] = yield* store.groups([iCalUId]);

        assert.strictEqual(group?.revision, 2);
        assert.strictEqual(
          DateTime.formatIso(group?.copies[0]?.startsAt ?? now),
          "2026-12-04T11:00:00.000Z",
        );
      }),
    );

    it.effect("remembers a later Graph touch so a stale fetch cannot undo it", () =>
      Effect.gen(function* () {
        const store = yield* CalendarEventStore;
        const { iCalUId, id } = fresh();
        const original = event({ iCalUId, graphEventId: id(ana) });
        const touched = { ...original, lastModifiedAt: minutesAfter(original.lastModifiedAt, 20) };

        const stale = event({
          iCalUId,
          graphEventId: id(ana),
          subject: Option.some("Old title"),
          lastModifiedAt: minutesAfter(original.lastModifiedAt, 10),
        });

        yield* store.apply(ana, [upsert(original, "a")], now);

        assert.deepStrictEqual(yield* store.apply(ana, [upsert(touched, "a")], now), []);
        assert.deepStrictEqual(yield* store.apply(ana, [upsert(stale, "b")], now), []);
        assert.strictEqual(yield* revisionOf(iCalUId), 1);
      }),
    );

    it.effect("keeps a removed copy out of its group and brings it back when found again", () =>
      Effect.gen(function* () {
        const store = yield* CalendarEventStore;
        const { iCalUId, id } = fresh();
        const copy = event({ iCalUId, graphEventId: id(ana) });

        yield* store.apply(ana, [upsert(copy, "a")], now);

        assert.deepStrictEqual(yield* store.apply(ana, [remove(id(ana))], now), [iCalUId]);
        assert.deepStrictEqual(yield* store.apply(ana, [remove(id(ana))], now), []);
        assert.deepStrictEqual(yield* store.groups([iCalUId]), [
          { iCalUId, revision: 2, copies: [] },
        ]);

        assert.deepStrictEqual(yield* store.apply(ana, [upsert(copy, "a")], now), [iCalUId]);
        assert.strictEqual((yield* store.groups([iCalUId]))[0]?.copies.length, 1);
        assert.strictEqual(yield* revisionOf(iCalUId), 3);
      }),
    );

    it.effect("ignores a 404 for a copy it never stored", () =>
      Effect.gen(function* () {
        const store = yield* CalendarEventStore;
        const { id } = fresh();

        assert.deepStrictEqual(yield* store.apply(ana, [remove(id(ana))], now), []);
      }),
    );

    it.effect("stores no subject of a Private event", () =>
      Effect.gen(function* () {
        const store = yield* CalendarEventStore;
        const { iCalUId, id } = fresh();

        yield* store.apply(
          ana,
          [upsert(event({ iCalUId, graphEventId: id(ana), isPrivate: true }), "a")],
          now,
        );

        const [group] = yield* store.groups([iCalUId]);

        assert.isTrue(Option.isNone(group?.copies[0]?.subject ?? Option.some("missing")));
        assert.isTrue(group?.copies[0]?.isPrivate);
      }),
    );

    it.effect("bumps a group once per call however many of its copies changed", () =>
      Effect.gen(function* () {
        const store = yield* CalendarEventStore;
        const first = fresh();
        const second = fresh();

        const changed = yield* store.apply(
          ana,
          [
            upsert(event({ iCalUId: second.iCalUId, graphEventId: second.id(ana) }), "a"),
            upsert(event({ iCalUId: first.iCalUId, graphEventId: first.id(ana) }), "a"),
            upsert(
              event({
                iCalUId: first.iCalUId,
                graphEventId: first.id(ana),
                lastModifiedAt: minutesAfter(now, -30),
              }),
              "b",
            ),
          ],
          now,
        );

        assert.deepStrictEqual(changed, [first.iCalUId, second.iCalUId]);
        assert.strictEqual(yield* revisionOf(first.iCalUId), 1);
        assert.strictEqual(yield* revisionOf(second.iCalUId), 1);
      }),
    );

    it.effect("gives Members' copies of one event written at once one revision each", () =>
      Effect.gen(function* () {
        const store = yield* CalendarEventStore;
        const { iCalUId, id } = fresh();
        const members = Arr.range(1, CONCURRENT_MEMBERS).map(memberId);

        const results = yield* Effect.forEach(
          members,
          (member) =>
            store.apply(member, [upsert(event({ iCalUId, graphEventId: id(member) }), "a")], now),
          { concurrency: "unbounded" },
        );

        assert.deepStrictEqual(
          results,
          members.map(() => [iCalUId]),
        );

        const [group] = yield* store.groups([iCalUId]);

        assert.strictEqual(group?.revision, CONCURRENT_MEMBERS);
        assert.deepStrictEqual(
          group?.copies.map((copy) => copy.memberId).toSorted(),
          members.toSorted(),
        );

        const again = yield* Effect.forEach(
          members,
          (member) =>
            store.apply(member, [upsert(event({ iCalUId, graphEventId: id(member) }), "a")], now),
          { concurrency: "unbounded" },
        );

        assert.deepStrictEqual(again.flat(), []);
        assert.strictEqual(yield* revisionOf(iCalUId), CONCURRENT_MEMBERS);
      }),
    );

    it.effect("writes two Members' changes to the same two events at once", () =>
      Effect.gen(function* () {
        const store = yield* CalendarEventStore;
        const first = fresh();
        const second = fresh();

        const both = (member: UserId, order: ReadonlyArray<typeof first>) =>
          store.apply(
            member,
            order.map((target) =>
              upsert(event({ iCalUId: target.iCalUId, graphEventId: target.id(member) }), "a"),
            ),
            now,
          );

        const results = yield* Effect.all(
          [both(ana, [first, second]), both(ben, [second, first])],
          { concurrency: "unbounded" },
        );

        assert.deepStrictEqual(results, [
          [first.iCalUId, second.iCalUId],
          [first.iCalUId, second.iCalUId],
        ]);
        assert.strictEqual(yield* revisionOf(first.iCalUId), 2);
        assert.strictEqual(yield* revisionOf(second.iCalUId), 2);
      }),
    );

    it.effect("reads groups with the revision their copies were written at", () =>
      Effect.gen(function* () {
        const store = yield* CalendarEventStore;
        const { iCalUId, id } = fresh();

        const reads = yield* Effect.all(
          [
            store.apply(ana, [upsert(event({ iCalUId, graphEventId: id(ana) }), "a")], now),
            store.groups([iCalUId]),
            store.apply(ben, [upsert(event({ iCalUId, graphEventId: id(ben) }), "a")], now),
            store.groups([iCalUId]),
          ],
          { concurrency: "unbounded" },
        );

        for (const read of [reads[1], reads[3]]) {
          for (const group of read) {
            assert.strictEqual(group.copies.length, group.revision);
          }
        }
      }),
    );

    it.effect("lists a Member's live copies overlapping a window, and of a Series", () =>
      Effect.gen(function* () {
        const store = yield* CalendarEventStore;
        const inside = fresh();
        const outside = fresh();
        const gone = fresh();
        const master = GraphEventId.make(`master-${inside.iCalUId}`);

        yield* store.apply(
          ana,
          [
            upsert(
              event({
                iCalUId: inside.iCalUId,
                graphEventId: inside.id(ana),
                kind: "occurrence",
                seriesMasterId: Option.some(master),
                startsAt: at("2026-12-10T09:30:00.000Z"),
                endsAt: at("2026-12-10T10:30:00.000Z"),
              }),
              "a",
            ),
            upsert(
              event({
                iCalUId: outside.iCalUId,
                graphEventId: outside.id(ana),
                startsAt: at("2026-12-10T12:00:00.000Z"),
                endsAt: at("2026-12-10T13:00:00.000Z"),
              }),
              "a",
            ),
            upsert(
              event({
                iCalUId: gone.iCalUId,
                graphEventId: gone.id(ana),
                kind: "occurrence",
                seriesMasterId: Option.some(master),
                startsAt: at("2026-12-10T10:00:00.000Z"),
                endsAt: at("2026-12-10T10:15:00.000Z"),
              }),
              "a",
            ),
          ],
          now,
        );
        yield* store.apply(ana, [remove(gone.id(ana))], now);

        const window = { from: at("2026-12-10T10:00:00.000Z"), to: at("2026-12-10T12:00:00.000Z") };

        assert.deepStrictEqual(
          (yield* store.storedIn(ana, window)).map((copy) => copy.graphEventId),
          [inside.id(ana)],
        );
        assert.deepStrictEqual(yield* store.storedIn(ben, window), []);
        assert.deepStrictEqual(
          (yield* store.storedOfSeries(ana, master)).map((copy) => copy.graphEventId),
          [inside.id(ana)],
        );
        assert.deepStrictEqual(yield* store.copyRefs(inside.iCalUId), [
          { memberId: ana, graphEventId: inside.id(ana) },
        ]);
      }),
    );

    it.effect(
      "lists the revisions of groups with a copy starting within a window, tombstones too, as plans are",
      () =>
        Effect.gen(function* () {
          const store = yield* CalendarEventStore;
          const underWay = fresh();
          const starting = fresh();
          const gone = fresh();
          const later = fresh();

          const copy = (group: ReturnType<typeof fresh>, startsAt: string, endsAt: string) =>
            upsert(
              event({
                iCalUId: group.iCalUId,
                graphEventId: group.id(ana),
                startsAt: at(startsAt),
                endsAt: at(endsAt),
              }),
              "a",
            );

          yield* store.apply(
            ana,
            [
              copy(underWay, "2026-12-11T09:30:00.000Z", "2026-12-11T10:30:00.000Z"),
              copy(starting, "2026-12-11T10:00:00.000Z", "2026-12-11T10:15:00.000Z"),
              copy(gone, "2026-12-11T10:30:00.000Z", "2026-12-11T10:45:00.000Z"),
              copy(later, "2026-12-11T12:00:00.000Z", "2026-12-11T13:00:00.000Z"),
            ],
            now,
          );
          yield* store.apply(ana, [remove(gone.id(ana))], now);

          const window = {
            from: at("2026-12-11T10:00:00.000Z"),
            to: at("2026-12-11T12:00:00.000Z"),
          };

          assert.deepStrictEqual(
            (yield* store.revisions(window)).filter(({ iCalUId }) =>
              [underWay, starting, gone, later].some((group) => group.iCalUId === iCalUId),
            ),
            [
              { iCalUId: starting.iCalUId, revision: 1 },
              { iCalUId: gone.iCalUId, revision: 2 },
            ].toSorted((a, b) => a.iCalUId.localeCompare(b.iCalUId)),
          );
        }),
    );

    it.effect("forgets copies that ended before a time, and their empty groups", () =>
      Effect.gen(function* () {
        const store = yield* CalendarEventStore;
        const old = fresh();
        const current = fresh();

        yield* store.apply(
          ana,
          [
            upsert(
              event({
                iCalUId: old.iCalUId,
                graphEventId: old.id(ana),
                startsAt: at("2026-01-01T10:00:00.000Z"),
                endsAt: at("2026-01-01T11:00:00.000Z"),
              }),
              "a",
            ),
            upsert(event({ iCalUId: current.iCalUId, graphEventId: current.id(ana) }), "a"),
          ],
          now,
        );

        assert.strictEqual(yield* store.forgetEndedBefore(at("2026-02-01T00:00:00.000Z")), 1);
        assert.deepStrictEqual(
          (yield* store.groups([old.iCalUId, current.iCalUId])).map(({ iCalUId }) => iCalUId),
          [current.iCalUId],
        );
      }),
    );
  });
});

describe("CalendarSyncStore on Postgres", () => {
  layer(CalendarStoresOnPostgres, { excludeTestServices: true })((it) => {
    it.effect("keeps one Graph Subscription per Member", () =>
      Effect.gen(function* () {
        const sync = yield* CalendarSyncStore;
        const first = SubscriptionId.make("subscription-1");
        const second = SubscriptionId.make("subscription-2");

        const subscription = {
          id: first,
          memberId: ana,
          clientStateHash: "hash-1",
          expiresAt: at("2026-12-10T00:00:00.000Z"),
          createdAt: now,
          renewedAt: Option.none(),
        };

        yield* sync.saveSubscription(subscription);
        yield* sync.saveSubscription({ ...subscription, renewedAt: Option.some(now) });

        assert.deepStrictEqual(
          yield* sync.subscriptionOf(ana),
          Option.some({ ...subscription, renewedAt: Option.some(now) }),
        );

        yield* sync.saveSubscription({ ...subscription, id: second, clientStateHash: "hash-2" });

        assert.deepStrictEqual(
          (yield* sync.subscriptions).map(({ id, memberId }) => ({ id, memberId })),
          [{ id: second, memberId: ana }],
        );
        assert.deepStrictEqual(yield* sync.subscriptionsById([first]), []);
        assert.deepStrictEqual(
          (yield* sync.subscriptionsById([first, second])).map(
            ({ clientStateHash }) => clientStateHash,
          ),
          ["hash-2"],
        );

        yield* sync.removeSubscription(second);

        assert.isTrue(Option.isNone(yield* sync.subscriptionOf(ana)));
      }),
    );

    it.effect("saves a Member's sync state only against the version it read", () =>
      Effect.gen(function* () {
        const sync = yield* CalendarSyncStore;

        const state: MemberSyncState = {
          ...initialState(ben),
          deltaWindowStart: Option.some(at("2026-12-04T00:00:00.000Z")),
          deltaCursor: Option.some(DeltaCursor.make("cursor-1")),
          farReconciledAt: Option.some(now),
          failure: Option.some({ since: now, detail: "This person has no Exchange mailbox." }),
        };

        assert.strictEqual(yield* sync.saveState(state, 0), "saved");
        assert.strictEqual(yield* sync.saveState(state, 0), "stale");

        const [saved] = yield* sync.statesOf([ben]);

        assert.deepStrictEqual(saved, { ...state, version: 1 });

        const results = yield* Effect.all(
          [
            sync.saveState({ ...state, deltaCursor: Option.some(DeltaCursor.make("cursor-2")) }, 1),
            sync.saveState({ ...state, deltaCursor: Option.some(DeltaCursor.make("cursor-3")) }, 1),
          ],
          { concurrency: "unbounded" },
        );

        assert.deepStrictEqual(results.toSorted(), ["saved", "stale"]);
        assert.strictEqual((yield* sync.statesOf([ben]))[0]?.version, 2);
      }),
    );

    it.effect("lets one run claim a schedule period", () =>
      Effect.gen(function* () {
        const sync = yield* CalendarSyncStore;
        const key = "calendar-near/2026-12-04T08:00:00.000Z";

        const claims = yield* Effect.all(
          [sync.claimRun(key, now), sync.claimRun(key, now), sync.claimRun(key, now)],
          { concurrency: "unbounded" },
        );

        assert.deepStrictEqual(claims.toSorted(), [false, false, true]);

        yield* sync.completeRun(key, now);

        assert.isFalse(yield* sync.claimRun(key, now));
      }),
    );
  });
});

const anaMailbox = EntraObjectId.make("00000000-0000-4000-8000-000000000001");

const benMailbox = EntraObjectId.make("00000000-0000-4000-8000-000000000002");

const graphEvents = new Map<string, CalendarEventData>();

const doorbells: Array<ReadonlyArray<ICalUId>> = [];

let nextDelta = Option.none<DeltaPage>();

const graphKey = (mailbox: EntraObjectId, graphEventId: GraphEventId) =>
  `${mailbox}/${graphEventId}`;

const putInGraph = (mailbox: EntraObjectId, data: CalendarEventData) =>
  Effect.sync(() => graphEvents.set(graphKey(mailbox, data.graphEventId), data));

const dropFromGraph = (mailbox: EntraObjectId, graphEventId: GraphEventId) =>
  Effect.sync(() => graphEvents.delete(graphKey(mailbox, graphEventId)));

const overlaps = (data: CalendarEventData, window: TimeWindow) =>
  DateTime.isLessThan(data.startsAt, window.to) && DateTime.isGreaterThan(data.endsAt, window.from);

const ScriptedGraphLayer = Layer.mergeAll(
  Layer.succeed(CalendarSource, {
    getEvent: (mailbox, graphEventId) =>
      Effect.sync(() =>
        Option.match(Option.fromNullishOr(graphEvents.get(graphKey(mailbox, graphEventId))), {
          onNone: () => FetchedEvent.cases.NotFound.make({}),
          onSome: (found) => FetchedEvent.cases.Found.make({ event: found }),
        }),
      ),
    listWindow: (mailbox, window) =>
      Effect.sync(() =>
        [...graphEvents].flatMap(([key, data]) =>
          key.startsWith(`${mailbox}/`) && overlaps(data, window) ? [data] : [],
        ),
      ),
    listOccurrences: () => Effect.succeed([]),
    readChanges: () =>
      Effect.sync(() =>
        Option.getOrElse(nextDelta, () => ({
          changed: [],
          removed: [],
          cursor: DeltaCursor.make("cursor-empty"),
          fullListing: false,
        })),
      ),
  }),
  Layer.succeed(CalendarSubscriptions, {
    enabled: false,
    create: () => Effect.die("subscriptions are off in this suite"),
    renew: () => Effect.die("subscriptions are off in this suite"),
    reauthorize: () => Effect.die("subscriptions are off in this suite"),
    remove: () => Effect.die("subscriptions are off in this suite"),
  }),
  Layer.succeed(CalendarJobs, { enqueue: () => Effect.void }),
  Layer.succeed(CalendarChanges, {
    publish: (iCalUIds) => Effect.sync(() => doorbells.push(iCalUIds)),
  }),
  Layer.succeed(
    Crypto.Crypto,
    Crypto.make({
      randomBytes: (size) => new Uint8Array(size),
      digest: (algorithm, data) =>
        Effect.promise(() => crypto.subtle.digest(algorithm, new Uint8Array(data))).pipe(
          Effect.map((digest) => new Uint8Array(digest)),
        ),
    }),
  ),
);

const seedOrganization = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const connectedAt = DateTime.toDate(at("2026-12-01T00:00:00.000Z"));

  yield* seedUsers;
  yield* sql`update "organizations" set "connectedAt" = ${connectedAt}`;
  yield* Effect.forEach(
    [
      { userId: ana, entraObjectId: anaMailbox },
      { userId: ben, entraObjectId: benMailbox },
    ],
    ({ userId, entraObjectId }) => sql`
      insert into "members" ("userId", "entraObjectId", "name", "email", "addresses", "joinedAt")
      values (${userId}, ${entraObjectId}, ${userId}, ${`${userId}@contoso.com`},
        ${[`${userId}@contoso.com`]}, ${connectedAt})
    `,
    { discard: true },
  );
});

const CalendarSyncOnPostgres = CalendarSyncService.layer({
  bootstrapAdminEmail: Option.none(),
}).pipe(
  Layer.provide([OrganizationRepositoryLayer, ScriptedGraphLayer]),
  Layer.provideMerge(CalendarRepositoryLayer),
  Layer.provideMerge(Layer.effectDiscard(seedOrganization).pipe(Layer.provideMerge(PgTestLayer))),
);

const startingIn = (minutes: number) =>
  Effect.map(DateTime.now, (current) => ({
    startsAt: DateTime.add(current, { minutes }),
    endsAt: DateTime.add(current, { minutes: minutes + 30 }),
  }));

const doorbellCount = Effect.sync(() => doorbells.length);

const eventChanged = (member: UserId, graphEventId: GraphEventId) =>
  CalendarJob.cases.EventChanged.make({ memberId: member, eventId: graphEventId });

describe("CalendarSyncService on Postgres", () => {
  layer(CalendarSyncOnPostgres, { excludeTestServices: true })((it) => {
    it.effect(
      "raises the revision once per real change when two Members' copies arrive at once",
      () =>
        Effect.gen(function* () {
          const sync = yield* CalendarSyncService;
          const store = yield* CalendarEventStore;
          const { iCalUId, id } = fresh();
          const times = yield* startingIn(60);

          yield* putInGraph(anaMailbox, event({ iCalUId, graphEventId: id(ana), ...times }));
          yield* putInGraph(benMailbox, event({ iCalUId, graphEventId: id(ben), ...times }));

          const before = yield* doorbellCount;
          const both = [eventChanged(ana, id(ana)), eventChanged(ben, id(ben))];

          yield* Effect.forEach(both, sync.run, { concurrency: "unbounded" });

          assert.strictEqual(yield* revisionOf(iCalUId), 2);
          assert.strictEqual((yield* doorbellCount) - before, 2);

          yield* Effect.forEach([...both, ...both], sync.run, { concurrency: "unbounded" });

          assert.strictEqual(yield* revisionOf(iCalUId), 2);
          assert.strictEqual((yield* doorbellCount) - before, 2);
          assert.strictEqual((yield* store.groups([iCalUId]))[0]?.copies.length, 2);
        }),
    );

    it.effect("finds a move earlier and a deletion whose notifications were lost", () =>
      Effect.gen(function* () {
        const sync = yield* CalendarSyncService;
        const store = yield* CalendarEventStore;
        const moved = fresh();
        const deleted = fresh();

        const original = event({
          iCalUId: moved.iCalUId,
          graphEventId: moved.id(ana),
          ...(yield* startingIn(60)),
        });

        yield* putInGraph(anaMailbox, original);
        yield* putInGraph(
          anaMailbox,
          event({
            iCalUId: deleted.iCalUId,
            graphEventId: deleted.id(ana),
            ...(yield* startingIn(90)),
          }),
        );
        yield* sync.run(eventChanged(ana, moved.id(ana)));
        yield* sync.run(eventChanged(ana, deleted.id(ana)));

        const earlier = yield* startingIn(30);

        yield* putInGraph(anaMailbox, {
          ...original,
          ...earlier,
          lastModifiedAt: DateTime.add(original.lastModifiedAt, { minutes: 5 }),
        });
        yield* dropFromGraph(anaMailbox, deleted.id(ana));

        yield* sync.run(CalendarJob.cases.ReconcileMember.make({ memberId: ana, horizon: "near" }));

        const groups = yield* store.groups([moved.iCalUId, deleted.iCalUId]);

        assert.deepStrictEqual(
          groups.map((group) => ({
            iCalUId: group.iCalUId,
            revision: group.revision,
            startsAt: group.copies.map((copy) => DateTime.formatIso(copy.startsAt)),
          })),
          [
            {
              iCalUId: moved.iCalUId,
              revision: 2,
              startsAt: [DateTime.formatIso(earlier.startsAt)],
            },
            { iCalUId: deleted.iCalUId, revision: 2, startsAt: [] },
          ].toSorted((a, b) => a.iCalUId.localeCompare(b.iCalUId)),
        );
      }),
    );

    it.effect("keeps a meeting that delta reports Removed because it moved out of the window", () =>
      Effect.gen(function* () {
        const sync = yield* CalendarSyncService;
        const store = yield* CalendarEventStore;
        const { iCalUId, id } = fresh();
        const original = event({ iCalUId, graphEventId: id(ana), ...(yield* startingIn(60)) });

        yield* putInGraph(anaMailbox, original);
        yield* sync.run(eventChanged(ana, id(ana)));

        const later = yield* startingIn(20 * 24 * 60);

        yield* putInGraph(anaMailbox, {
          ...original,
          ...later,
          lastModifiedAt: DateTime.add(original.lastModifiedAt, { minutes: 5 }),
        });

        nextDelta = Option.some({
          changed: [],
          removed: [id(ana)],
          cursor: DeltaCursor.make("cursor-after-move"),
          fullListing: false,
        });

        yield* sync.run(CalendarJob.cases.ReconcileMember.make({ memberId: ana, horizon: "far" }));

        nextDelta = Option.none();

        const [group] = yield* store.groups([iCalUId]);

        assert.deepStrictEqual(
          group?.copies.map((copy) => DateTime.formatIso(copy.startsAt)),
          [DateTime.formatIso(later.startsAt)],
        );
      }),
    );
  });
});

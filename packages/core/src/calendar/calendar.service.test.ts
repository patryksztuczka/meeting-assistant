// @effect-diagnostics unstableApiUsage:off -- the service under test hashes copies with SHA-256 from Crypto (defaults.random), and tsconfig.base.json does not list effect/Crypto in allowedUnstableApis yet.
import { assert, describe, it } from "@effect/vitest";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { Crypto, DateTime, Effect, Layer, Option, Ref } from "effect";
import { TestClock } from "effect/testing";

import {
  EntraObjectId,
  OrganizationService,
  defaultOrganizationPolicy,
} from "../organization/index.ts";
import type { MemberRecord } from "../organization/index.ts";
import { CalendarChanges } from "./calendar-changes.ts";
import { CalendarEventStore, CopyChange } from "./calendar-event.store.ts";
import type { CopyRef } from "./calendar-event.store.ts";
import { GraphEventId, ICalUId, SubscriptionId } from "./calendar-event.ts";
import type { CalendarEventData } from "./calendar-event.ts";
import { CalendarSource, FetchedEvent } from "./calendar-source.ts";
import type { CalendarSourceApi } from "./calendar-source.ts";
import { CalendarSubscriptions } from "./calendar-subscriptions.ts";
import { CalendarSyncStore } from "./calendar-sync.store.ts";
import type { MemberSyncState, StoredSubscription } from "./calendar-sync.store.ts";
import { CalendarSourceError } from "./calendar.errors.ts";
import { CalendarService } from "./calendar.service.ts";
import { CopyWriter } from "./copy-writer.service.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);

const now = at("2026-12-04T09:58:00.000Z");

const iCalUId = ICalUId.make("ical-standup");

const ana = {
  userId: UserId.make("user-ana"),
  mailbox: EntraObjectId.make("00000000-0000-4000-8000-000000000001"),
};

const ben = {
  userId: UserId.make("user-ben"),
  mailbox: EntraObjectId.make("00000000-0000-4000-8000-000000000002"),
};

const carl = UserId.make("user-carl");

const memberOf = (person: typeof ana): MemberRecord => ({
  userId: person.userId,
  objectId: Option.some(person.mailbox),
  name: person.userId,
  email: `${person.userId}@contoso.com`,
  addresses: [],
  isAdmin: false,
});

const event = (graphEventId: string, startsAt: string): CalendarEventData => ({
  graphEventId: GraphEventId.make(graphEventId),
  iCalUId,
  kind: "single",
  seriesMasterId: Option.none(),
  subject: Option.some("Standup"),
  startsAt: at(startsAt),
  endsAt: DateTime.add(at(startsAt), { minutes: 15 }),
  allDay: false,
  cancelled: false,
  isPrivate: false,
  organizer: Option.none(),
  isOrganizer: false,
  response: "accepted",
  respondedAt: Option.none(),
  attendees: [],
  onlineMeetingUrl: Option.none(),
  location: Option.none(),
  bodyUrls: [],
  lastModifiedAt: at("2026-12-04T09:50:00.000Z"),
});

const ref = (memberId: UserId, graphEventId: string): CopyRef => ({
  memberId,
  graphEventId: GraphEventId.make(graphEventId),
});

const WebCrypto = Layer.succeed(
  Crypto.Crypto,
  Crypto.make({
    randomBytes: (size) => new Uint8Array(size),
    digest: (algorithm, data) =>
      Effect.promise(() => crypto.subtle.digest(algorithm, new Uint8Array(data))).pipe(
        Effect.map((digest) => new Uint8Array(digest)),
      ),
  }),
);

interface Script {
  readonly connected?: boolean;
  readonly refs?: ReadonlyArray<CopyRef>;
  readonly source?: Partial<CalendarSourceApi>;
  readonly states?: ReadonlyArray<MemberSyncState>;
  readonly subscriptions?: ReadonlyArray<StoredSubscription>;
}

interface Recorded {
  readonly applied: Ref.Ref<ReadonlyArray<string>>;
  readonly published: Ref.Ref<ReadonlyArray<ReadonlyArray<ICalUId>>>;
}

const withCalendar = <A, E>(
  script: Script,
  test: (calendar: CalendarService["Service"], recorded: Recorded) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(now));

    const recorded: Recorded = {
      applied: yield* Ref.make<ReadonlyArray<string>>([]),
      published: yield* Ref.make<ReadonlyArray<ReadonlyArray<ICalUId>>>([]),
    };

    const layer = CalendarService.layerNoDeps.pipe(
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
            members: [memberOf(ana), memberOf(ben)],
          }),
        }),
        Layer.mock(CalendarSource, { ...script.source }),
        Layer.succeed(CalendarSubscriptions, {
          enabled: true,
          create: () => Effect.die("not used"),
          renew: () => Effect.die("not used"),
          reauthorize: () => Effect.die("not used"),
          remove: () => Effect.die("not used"),
        }),
        Layer.mock(CalendarEventStore, {
          copyRefs: () => Effect.succeed(script.refs ?? []),
          apply: (memberId, changes) =>
            Effect.as(
              Ref.update(recorded.applied, (all) => [
                ...all,
                ...changes.map(
                  CopyChange.match({
                    Upsert: ({ event: data }) =>
                      `${memberId} upsert ${data.graphEventId} ${DateTime.formatIso(data.startsAt)}`,
                    Remove: ({ graphEventId }) => `${memberId} remove ${graphEventId}`,
                  }),
                ),
              ]),
              [iCalUId],
            ),
        }),
        Layer.mock(CalendarSyncStore, {
          statesOf: (memberIds) =>
            Effect.succeed(
              (script.states ?? []).filter((state) => memberIds.includes(state.memberId)),
            ),
          subscriptions: Effect.succeed(script.subscriptions ?? []),
        }),
        Layer.succeed(CalendarChanges, {
          publish: (changed) => Ref.update(recorded.published, (all) => [...all, changed]),
        }),
        WebCrypto,
      ]),
    );

    return yield* CalendarService.pipe(
      Effect.flatMap((calendar) => test(calendar, recorded)),
      Effect.provide(layer),
    );
  });

describe("CalendarService.refreshGroup", () => {
  it.effect("fetches every Member's copy by id and stores what changed", () =>
    withCalendar(
      {
        refs: [ref(ana.userId, "ana-copy"), ref(ben.userId, "ben-copy"), ref(carl, "carl-copy")],
        source: {
          getEvent: (_mailbox, id) =>
            Effect.succeed(
              id === "ana-copy"
                ? FetchedEvent.cases.Found.make({
                    event: event("ana-copy", "2026-12-04T10:30:00.000Z"),
                  })
                : FetchedEvent.cases.NotFound.make({}),
            ),
        },
      },
      (calendar, recorded) =>
        Effect.gen(function* () {
          yield* calendar.refreshGroup(iCalUId);

          assert.deepStrictEqual((yield* Ref.get(recorded.applied)).toSorted(), [
            "user-ana upsert ana-copy 2026-12-04T10:30:00.000Z",
            "user-ben remove ben-copy",
          ]);
          assert.deepStrictEqual(yield* Ref.get(recorded.published), [[iCalUId], [iCalUId]]);
        }),
    ),
  );

  it.effect("says the calendar is unavailable when Graph cannot answer", () =>
    withCalendar(
      {
        refs: [ref(ana.userId, "ana-copy")],
        source: {
          getEvent: (mailbox) =>
            Effect.fail(
              new CalendarSourceError({
                mailbox,
                reason: "unavailable",
                retryable: true,
                cause: "503",
              }),
            ),
        },
      },
      (calendar) =>
        Effect.gen(function* () {
          const error = yield* calendar.refreshGroup(iCalUId).pipe(Effect.flip);

          assert.strictEqual(error._tag, "CalendarUnavailableError");
          assert.strictEqual(error.iCalUId, iCalUId);
        }),
    ),
  );
});

describe("CalendarService.statusOf", () => {
  const synced = (memberId: UserId, overrides: Partial<MemberSyncState> = {}): MemberSyncState => ({
    memberId,
    version: 2,
    deltaWindowStart: Option.none(),
    deltaCursor: Option.none(),
    nearReconciledAt: Option.some(at("2026-12-04T09:55:00.000Z")),
    farReconciledAt: Option.some(at("2026-12-04T09:07:00.000Z")),
    failure: Option.none(),
    ...overrides,
  });

  const statusOf = (status: {
    readonly state: string;
    readonly changeNotifications: boolean;
    readonly lastSyncedAt: DateTime.Utc | null;
    readonly detail: string | null;
  }) => ({
    state: status.state,
    changeNotifications: status.changeNotifications,
    lastSyncedAt: status.lastSyncedAt === null ? null : DateTime.formatIso(status.lastSyncedAt),
    detail: status.detail,
  });

  it.effect("tells each Member's calendar state", () =>
    withCalendar(
      {
        states: [
          synced(ana.userId),
          synced(ben.userId, {
            failure: Option.some({ since: now, detail: "This person has no Exchange mailbox." }),
          }),
        ],
        subscriptions: [
          {
            id: SubscriptionId.make("subscription-ana"),
            memberId: ana.userId,
            clientStateHash: "hash",
            expiresAt: at("2026-12-10T00:00:00.000Z"),
            createdAt: at("2026-12-03T00:00:00.000Z"),
            renewedAt: Option.none(),
          },
        ],
      },
      (calendar) =>
        Effect.gen(function* () {
          const statuses = yield* calendar.statusOf([ana.userId, ben.userId, carl]);

          assert.deepStrictEqual(
            [...statuses].map(([memberId, status]) => [memberId, statusOf(status)]),
            [
              [
                ana.userId,
                {
                  state: "current",
                  changeNotifications: true,
                  lastSyncedAt: "2026-12-04T09:55:00.000Z",
                  detail: null,
                },
              ],
              [
                ben.userId,
                {
                  state: "failing",
                  changeNotifications: false,
                  lastSyncedAt: "2026-12-04T09:55:00.000Z",
                  detail: "This person has no Exchange mailbox.",
                },
              ],
              [
                carl,
                { state: "starting", changeNotifications: false, lastSyncedAt: null, detail: null },
              ],
            ],
          );
        }),
    ),
  );

  it.effect("waits for the Connection before reading any calendar", () =>
    withCalendar({ connected: false }, (calendar) =>
      Effect.gen(function* () {
        const statuses = yield* calendar.statusOf([ana.userId]);

        assert.strictEqual(statuses.get(ana.userId)?.state, "waiting_for_connection");
      }),
    ),
  );
});

import {
  CalendarEventStore,
  CalendarSyncStore,
  CopyChange,
  DeltaCursor,
  EventKind,
  EventResponse,
  GraphEventId,
  ICalUId,
  SubscriptionId,
  isRealChange,
  refreshOf,
} from "@meeting-assistant/core/calendar";
import type {
  CalendarEventCopy,
  CalendarEventData,
  CopyRefresh,
  MemberSyncState,
  StoredCopyVersion,
  StoredSubscription,
  TimeWindow,
} from "@meeting-assistant/core/calendar";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { Array as Arr, DateTime, Effect, Layer, Option, Order, Predicate, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

const Time = Schema.DateTimeUtcFromDate;

const OptionalTime = Schema.OptionFromNullOr(Time);

const PersonJson = Schema.Struct({ name: Schema.String, address: Schema.String });

const AttendeeJson = Schema.Struct({
  name: Schema.String,
  address: Schema.String,
  kind: Schema.Literals(["required", "optional", "resource"]),
  response: EventResponse,
  respondedAt: Schema.OptionFromNullOr(Schema.DateTimeUtcFromString),
});

const copyFields = {
  memberId: UserId,
  graphEventId: GraphEventId,
  iCalUId: ICalUId,
  kind: EventKind,
  seriesMasterId: Schema.OptionFromNullOr(GraphEventId),
  subject: Schema.OptionFromNullOr(Schema.String),
  startsAt: Time,
  endsAt: Time,
  allDay: Schema.Boolean,
  cancelled: Schema.Boolean,
  isPrivate: Schema.Boolean,
  isOrganizer: Schema.Boolean,
  response: EventResponse,
  respondedAt: OptionalTime,
  onlineMeetingUrl: Schema.OptionFromNullOr(Schema.String),
  location: Schema.OptionFromNullOr(Schema.String),
  lastModifiedAt: Time,
};

const CopyRow = Schema.Struct({
  ...copyFields,
  organizer: Schema.OptionFromNullOr(PersonJson),
  attendees: Schema.Array(AttendeeJson),
  bodyUrls: Schema.Array(Schema.String),
});

const decodeCopyRow = Schema.decodeUnknownEffect(CopyRow);

const InsertCopy = Schema.Struct({
  ...copyFields,
  organizer: Schema.OptionFromNullOr(Schema.fromJsonString(PersonJson)),
  attendees: Schema.fromJsonString(Schema.Array(AttendeeJson)),
  bodyUrls: Schema.fromJsonString(Schema.Array(Schema.String)),
  contentHash: Schema.String,
  removedAt: OptionalTime,
  syncedAt: Time,
});

const VersionRow = Schema.Struct({
  graphEventId: GraphEventId,
  iCalUId: ICalUId,
  contentHash: Schema.String,
  lastModifiedAt: Time,
  removed: Schema.Boolean,
});

type VersionRow = typeof VersionRow.Type;

const MemberIds = Schema.Struct({
  memberId: UserId,
  graphEventIds: Schema.Array(GraphEventId),
});

const MemberWindow = Schema.Struct({ memberId: UserId, from: Time, to: Time });

const Window = Schema.Struct({ from: Time, to: Time });

const Tombstones = Schema.Struct({
  memberId: UserId,
  graphEventIds: Schema.Array(GraphEventId),
  at: Time,
});

const Touch = Schema.Struct({
  memberId: UserId,
  graphEventId: GraphEventId,
  contentHash: Schema.String,
  lastModifiedAt: Time,
  at: Time,
});

const GroupKey = Schema.Struct({ iCalUId: ICalUId });

const GroupRevisionRow = Schema.Struct({ iCalUId: ICalUId, revision: Schema.Int });

const GroupHead = Schema.Struct({
  groupICalUId: ICalUId,
  revision: Schema.Int,
  memberId: Schema.NullOr(UserId),
});

const decodeGroupHead = Schema.decodeUnknownEffect(GroupHead);

const CopyRefRow = Schema.Struct({ memberId: UserId, graphEventId: GraphEventId });

const SubscriptionRow = Schema.Struct({
  id: SubscriptionId,
  memberId: UserId,
  clientStateHash: Schema.String,
  expiresAt: Time,
  createdAt: Time,
  renewedAt: OptionalTime,
});

const StateRow = Schema.Struct({
  memberId: UserId,
  version: Schema.Int,
  deltaWindowStart: OptionalTime,
  deltaCursor: Schema.OptionFromNullOr(DeltaCursor),
  nearReconciledAt: OptionalTime,
  farReconciledAt: OptionalTime,
  failingSince: OptionalTime,
  failure: Schema.OptionFromNullOr(Schema.String),
});

type StateRow = typeof StateRow.Type;

const SaveState = Schema.Struct({ row: StateRow, expectedVersion: Schema.Int });

const RunClaim = Schema.Struct({ key: Schema.String, at: Time });

const byICalUId = Order.mapInput(Order.String, (id: ICalUId) => id);

const copyOf = (row: typeof CopyRow.Type): CalendarEventCopy => ({
  memberId: row.memberId,
  graphEventId: row.graphEventId,
  iCalUId: row.iCalUId,
  kind: row.kind,
  seriesMasterId: row.seriesMasterId,
  subject: row.subject,
  startsAt: row.startsAt,
  endsAt: row.endsAt,
  allDay: row.allDay,
  cancelled: row.cancelled,
  isPrivate: row.isPrivate,
  organizer: row.organizer,
  isOrganizer: row.isOrganizer,
  response: row.response,
  respondedAt: row.respondedAt,
  attendees: row.attendees,
  onlineMeetingUrl: row.onlineMeetingUrl,
  location: row.location,
  bodyUrls: row.bodyUrls,
  lastModifiedAt: row.lastModifiedAt,
});

const insertRowOf = (
  memberId: UserId,
  event: CalendarEventData,
  contentHash: string,
  at: DateTime.Utc,
): typeof InsertCopy.Type => ({
  memberId,
  graphEventId: event.graphEventId,
  iCalUId: event.iCalUId,
  kind: event.kind,
  seriesMasterId: event.seriesMasterId,
  subject: event.isPrivate ? Option.none() : event.subject,
  startsAt: event.startsAt,
  endsAt: event.endsAt,
  allDay: event.allDay,
  cancelled: event.cancelled,
  isPrivate: event.isPrivate,
  isOrganizer: event.isOrganizer,
  response: event.response,
  respondedAt: event.respondedAt,
  onlineMeetingUrl: event.onlineMeetingUrl,
  location: event.location,
  lastModifiedAt: event.lastModifiedAt,
  organizer: event.organizer,
  attendees: event.attendees,
  bodyUrls: event.bodyUrls,
  contentHash,
  removedAt: Option.none(),
  syncedAt: at,
});

const stateOf = (row: StateRow): MemberSyncState => ({
  memberId: row.memberId,
  version: row.version,
  deltaWindowStart: row.deltaWindowStart,
  deltaCursor: row.deltaCursor,
  nearReconciledAt: row.nearReconciledAt,
  farReconciledAt: row.farReconciledAt,
  failure: Option.flatMap(row.failingSince, (since) =>
    Option.map(row.failure, (detail) => ({ since, detail })),
  ),
});

const rowOfState = (state: MemberSyncState): StateRow => ({
  memberId: state.memberId,
  version: state.version,
  deltaWindowStart: state.deltaWindowStart,
  deltaCursor: state.deltaCursor,
  nearReconciledAt: state.nearReconciledAt,
  farReconciledAt: state.farReconciledAt,
  failingSince: Option.map(state.failure, ({ since }) => since),
  failure: Option.map(state.failure, ({ detail }) => detail),
});

const idOf = CopyChange.match({
  Upsert: ({ event }) => event.graphEventId,
  Remove: ({ graphEventId }) => graphEventId,
});

const upsertOf = (change: CopyChange) =>
  Predicate.isTagged(change, "Upsert") ? Option.some(change) : Option.none();

const modifiedAt = (change: CopyChange | undefined) =>
  Option.map(
    Option.flatMap(Option.fromNullishOr(change), upsertOf),
    ({ event }) => event.lastModifiedAt,
  );

const latestPerCopy = (changes: ReadonlyArray<CopyChange>): ReadonlyArray<CopyChange> => {
  const latest = new Map<GraphEventId, CopyChange>();

  for (const change of changes) {
    const id = idOf(change);
    const previous = modifiedAt(latest.get(id));

    const keepPrevious =
      Option.isSome(previous) &&
      Option.exists(modifiedAt(change), (current) =>
        DateTime.isGreaterThan(previous.value, current),
      );

    if (!keepPrevious) latest.set(id, change);
  }

  return [...latest.values()];
};

interface Decision {
  readonly change: CopyChange;
  readonly stored: Option.Option<StoredCopyVersion>;
  readonly refresh: CopyRefresh;
}

const decide = (
  changes: ReadonlyArray<CopyChange>,
  rows: ReadonlyArray<VersionRow>,
): ReadonlyArray<Decision> => {
  const byId = new Map(rows.map((row) => [row.graphEventId, row] as const));

  return changes.map((change) => {
    const stored = Option.fromNullishOr(byId.get(idOf(change)));

    return { change, stored, refresh: refreshOf(stored, change) };
  });
};

const groupsOf = (decision: Decision): ReadonlyArray<ICalUId> => [
  ...Option.toArray(Option.map(upsertOf(decision.change), ({ event }) => event.iCalUId)),
  ...Option.toArray(Option.map(decision.stored, (stored) => stored.iCalUId)),
];

const sortedGroups = (decisions: ReadonlyArray<Decision>) =>
  Arr.sort(Arr.dedupe(decisions.flatMap(groupsOf)), byICalUId);

const CalendarEventRepositoryLayer = Layer.effect(
  CalendarEventStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const copyColumns = sql`
      "memberId", "graphEventId", "iCalUId", "kind", "seriesMasterId", "subject", "startsAt",
      "endsAt", "allDay", "cancelled", "isPrivate", "isOrganizer", "organizer", "response",
      "respondedAt", "attendees", "onlineMeetingUrl", "location", "bodyUrls", "lastModifiedAt"
    `;

    const findVersions = SqlSchema.findAll({
      Request: MemberIds,
      Result: VersionRow,
      execute: ({ memberId, graphEventIds }) => sql`
        select "graphEventId", "iCalUId", "contentHash", "lastModifiedAt",
          "removedAt" is not null as "removed"
        from "calendar_events"
        where "memberId" = ${memberId} and ${sql.in("graphEventId", graphEventIds)}
      `,
    });

    const lockVersions = SqlSchema.findAll({
      Request: MemberIds,
      Result: VersionRow,
      execute: ({ memberId, graphEventIds }) => sql`
        select "graphEventId", "iCalUId", "contentHash", "lastModifiedAt",
          "removedAt" is not null as "removed"
        from "calendar_events"
        where "memberId" = ${memberId} and ${sql.in("graphEventId", graphEventIds)}
        order by "graphEventId"
        for update
      `,
    });

    const lockGroups = SqlSchema.void({
      Request: Schema.Array(GroupKey),
      execute: (keys) => sql`
        insert into "calendar_event_groups" ${sql.insert(keys)}
        on conflict ("iCalUId") do update set "revision" = "calendar_event_groups"."revision"
      `,
    });

    const bumpRevisions = SqlSchema.findAll({
      Request: Schema.Array(ICalUId),
      Result: GroupKey,
      execute: (iCalUIds) => sql`
        update "calendar_event_groups" set "revision" = "revision" + 1
        where ${sql.in("iCalUId", iCalUIds)}
        returning "iCalUId"
      `,
    });

    const upsertCopies = SqlSchema.void({
      Request: Schema.Array(InsertCopy),
      execute: (rows) => sql`
        insert into "calendar_events" ${sql.insert(rows)}
        on conflict ("memberId", "graphEventId") do update set
          "iCalUId" = excluded."iCalUId",
          "kind" = excluded."kind",
          "seriesMasterId" = excluded."seriesMasterId",
          "subject" = excluded."subject",
          "startsAt" = excluded."startsAt",
          "endsAt" = excluded."endsAt",
          "allDay" = excluded."allDay",
          "cancelled" = excluded."cancelled",
          "isPrivate" = excluded."isPrivate",
          "isOrganizer" = excluded."isOrganizer",
          "organizer" = excluded."organizer",
          "response" = excluded."response",
          "respondedAt" = excluded."respondedAt",
          "attendees" = excluded."attendees",
          "onlineMeetingUrl" = excluded."onlineMeetingUrl",
          "location" = excluded."location",
          "bodyUrls" = excluded."bodyUrls",
          "contentHash" = excluded."contentHash",
          "lastModifiedAt" = excluded."lastModifiedAt",
          "removedAt" = null,
          "syncedAt" = excluded."syncedAt"
      `,
    });

    const tombstone = SqlSchema.void({
      Request: Tombstones,
      execute: ({ memberId, graphEventIds, at }) => sql`
        update "calendar_events" set "removedAt" = ${at}, "syncedAt" = ${at}
        where "memberId" = ${memberId} and ${sql.in("graphEventId", graphEventIds)}
          and "removedAt" is null
      `,
    });

    const touch = SqlSchema.void({
      Request: Touch,
      execute: ({ memberId, graphEventId, contentHash, lastModifiedAt, at }) => sql`
        update "calendar_events" set "lastModifiedAt" = ${lastModifiedAt}, "syncedAt" = ${at}
        where "memberId" = ${memberId} and "graphEventId" = ${graphEventId}
          and "contentHash" = ${contentHash} and "lastModifiedAt" < ${lastModifiedAt}
          and "removedAt" is null
      `,
    });

    const findIn = SqlSchema.findAll({
      Request: MemberWindow,
      Result: CopyRow,
      execute: ({ memberId, from, to }) => sql`
        select ${copyColumns} from "calendar_events"
        where "memberId" = ${memberId} and "removedAt" is null
          and "startsAt" < ${to} and "endsAt" > ${from}
        order by "startsAt", "graphEventId"
      `,
    });

    const findOfSeries = SqlSchema.findAll({
      Request: Schema.Struct({ memberId: UserId, seriesMasterId: GraphEventId }),
      Result: CopyRow,
      execute: ({ memberId, seriesMasterId }) => sql`
        select ${copyColumns} from "calendar_events"
        where "memberId" = ${memberId} and "seriesMasterId" = ${seriesMasterId}
          and "removedAt" is null
        order by "startsAt", "graphEventId"
      `,
    });

    const findCopyRefs = SqlSchema.findAll({
      Request: ICalUId,
      Result: CopyRefRow,
      execute: (iCalUId) => sql`
        select "memberId", "graphEventId" from "calendar_events"
        where "iCalUId" = ${iCalUId} and "removedAt" is null
        order by "memberId", "graphEventId"
      `,
    });

    const findRevisions = SqlSchema.findAll({
      Request: Window,
      Result: GroupRevisionRow,
      execute: ({ from, to }) => sql`
        select "g"."iCalUId", "g"."revision" from "calendar_event_groups" "g"
        where exists (
          select 1 from "calendar_events" "e"
          where "e"."iCalUId" = "g"."iCalUId" and "e"."startsAt" >= ${from} and "e"."startsAt" < ${to}
        )
        order by "g"."iCalUId"
      `,
    });

    const deleteEndedCopies = SqlSchema.findOne({
      Request: Time,
      Result: Schema.Struct({ forgotten: Schema.Int }),
      execute: (at) => sql`
        with "forgotten" as (
          delete from "calendar_events" where "endsAt" < ${at} returning 1
        )
        select count(*)::int as "forgotten" from "forgotten"
      `,
    });

    const deleteEmptyGroups = SqlSchema.void({
      Request: Schema.Void,
      execute: () => sql`
        delete from "calendar_event_groups" where "iCalUId" in (
          select "g"."iCalUId" from "calendar_event_groups" "g"
          where not exists (select 1 from "calendar_events" "e" where "e"."iCalUId" = "g"."iCalUId")
          for update skip locked
        )
      `,
    });

    const versionsOf = (memberId: UserId, graphEventIds: ReadonlyArray<GraphEventId>) =>
      graphEventIds.length === 0 ? Effect.succeed([]) : findVersions({ memberId, graphEventIds });

    const touchAll = (memberId: UserId, decisions: ReadonlyArray<Decision>, at: DateTime.Utc) =>
      Effect.forEach(
        decisions.filter((decision) => decision.refresh === "touch"),
        ({ change }) =>
          Option.match(upsertOf(change), {
            onNone: () => Effect.void,
            onSome: (upsert) =>
              touch({
                memberId,
                graphEventId: upsert.event.graphEventId,
                contentHash: upsert.contentHash,
                lastModifiedAt: upsert.event.lastModifiedAt,
                at,
              }),
          }),
        { discard: true },
      );

    const writeChanges = Effect.fnUntraced(function* (
      memberId: UserId,
      planned: ReadonlyArray<Decision>,
      at: DateTime.Utc,
    ) {
      yield* lockGroups(sortedGroups(planned).map((iCalUId) => ({ iCalUId })));

      const locked = yield* lockVersions({
        memberId,
        graphEventIds: planned.map(({ change }) => idOf(change)),
      });

      const final = decide(
        planned.map(({ change }) => change),
        locked,
      ).filter((decision) => isRealChange(decision.refresh));

      const upserts = final.flatMap(({ change }) =>
        Option.toArray(
          Option.map(upsertOf(change), (upsert) =>
            insertRowOf(memberId, upsert.event, upsert.contentHash, at),
          ),
        ),
      );

      if (upserts.length > 0) {
        yield* upsertCopies(upserts);
      }

      const removed = final.flatMap(({ change, refresh }) =>
        refresh === "tombstone" ? [idOf(change)] : [],
      );

      if (removed.length > 0) {
        yield* tombstone({ memberId, graphEventIds: removed, at });
      }

      const changed = sortedGroups(final);

      return changed.length === 0
        ? []
        : (yield* bumpRevisions(changed)).map(({ iCalUId }) => iCalUId);
    });

    const apply = Effect.fnUntraced(function* (
      memberId: UserId,
      changes: ReadonlyArray<CopyChange>,
      at: DateTime.Utc,
    ) {
      const latest = latestPerCopy(changes);
      const before = decide(latest, yield* versionsOf(memberId, latest.map(idOf)));
      const planned = before.filter((decision) => isRealChange(decision.refresh));

      const changed = planned.length === 0 ? [] : yield* writeChanges(memberId, planned, at);

      yield* touchAll(memberId, before, at);

      return Arr.sort(changed, byICalUId);
    });

    const groups = Effect.fnUntraced(function* (iCalUIds: ReadonlyArray<ICalUId>) {
      const rows = yield* sql<typeof GroupHead.Encoded>`
        select "g"."iCalUId" as "groupICalUId", "g"."revision", "e".*
        from "calendar_event_groups" "g"
        left join "calendar_events" "e"
          on "e"."iCalUId" = "g"."iCalUId" and "e"."removedAt" is null
        where ${sql.in("g.iCalUId", iCalUIds)}
        order by "g"."iCalUId", "e"."startsAt", "e"."memberId", "e"."graphEventId"
      `;

      const heads = new Map<ICalUId, { revision: number; copies: Array<CalendarEventCopy> }>();

      for (const row of rows) {
        const head = yield* decodeGroupHead(row);
        const entry = heads.get(head.groupICalUId) ?? { revision: head.revision, copies: [] };

        if (head.memberId !== null) {
          entry.copies.push(copyOf(yield* decodeCopyRow(row)));
        }

        heads.set(head.groupICalUId, entry);
      }

      return [...heads].map(([iCalUId, { revision, copies }]) => ({ iCalUId, revision, copies }));
    });

    const forgetEndedBefore = Effect.fnUntraced(function* (at: DateTime.Utc) {
      const { forgotten } = yield* deleteEndedCopies(at);

      yield* deleteEmptyGroups(undefined);

      return forgotten;
    });

    return CalendarEventStore.of({
      apply: (memberId, changes, at) =>
        (changes.length === 0 ? Effect.succeed([]) : apply(memberId, changes, at)).pipe(
          sql.withTransaction,
          Effect.orDie,
          Effect.withSpan("CalendarRepository.apply"),
        ),
      storedIn: (memberId, window: TimeWindow) =>
        findIn({ memberId, from: window.from, to: window.to }).pipe(
          Effect.map(Arr.map(copyOf)),
          Effect.orDie,
          Effect.withSpan("CalendarRepository.storedIn"),
        ),
      storedOfSeries: (memberId, seriesMasterId) =>
        findOfSeries({ memberId, seriesMasterId }).pipe(
          Effect.map(Arr.map(copyOf)),
          Effect.orDie,
          Effect.withSpan("CalendarRepository.storedOfSeries"),
        ),
      copyRefs: (iCalUId) =>
        findCopyRefs(iCalUId).pipe(Effect.orDie, Effect.withSpan("CalendarRepository.copyRefs")),
      groups: (iCalUIds) =>
        (iCalUIds.length === 0 ? Effect.succeed([]) : groups(iCalUIds)).pipe(
          Effect.orDie,
          Effect.withSpan("CalendarRepository.groups"),
        ),
      revisions: (window) =>
        findRevisions(window).pipe(Effect.orDie, Effect.withSpan("CalendarRepository.revisions")),
      forgetEndedBefore: (at) =>
        forgetEndedBefore(at).pipe(
          sql.withTransaction,
          Effect.orDie,
          Effect.withSpan("CalendarRepository.forgetEndedBefore"),
        ),
    });
  }),
);

const CalendarSyncRepositoryLayer = Layer.effect(
  CalendarSyncStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const subscriptionColumns = sql`
      "id", "memberId", "clientStateHash", "expiresAt", "createdAt", "renewedAt"
    `;

    const stateColumns = sql`
      "memberId", "version", "deltaWindowStart", "deltaCursor", "nearReconciledAt",
      "farReconciledAt", "failingSince", "failure"
    `;

    const findSubscriptions = SqlSchema.findAll({
      Request: Schema.Void,
      Result: SubscriptionRow,
      execute: () => sql`
        select ${subscriptionColumns} from "graph_subscriptions" order by "memberId"
      `,
    });

    const findSubscriptionsById = SqlSchema.findAll({
      Request: Schema.Array(SubscriptionId),
      Result: SubscriptionRow,
      execute: (ids) => sql`
        select ${subscriptionColumns} from "graph_subscriptions" where ${sql.in("id", ids)}
      `,
    });

    const findSubscriptionOf = SqlSchema.findOneOption({
      Request: UserId,
      Result: SubscriptionRow,
      execute: (memberId) => sql`
        select ${subscriptionColumns} from "graph_subscriptions" where "memberId" = ${memberId}
      `,
    });

    const upsertSubscription = SqlSchema.void({
      Request: SubscriptionRow,
      execute: (row) => sql`
        insert into "graph_subscriptions" ${sql.insert(row)}
        on conflict ("memberId") do update set
          "id" = excluded."id",
          "clientStateHash" = excluded."clientStateHash",
          "expiresAt" = excluded."expiresAt",
          "createdAt" = excluded."createdAt",
          "renewedAt" = excluded."renewedAt"
      `,
    });

    const deleteSubscription = SqlSchema.void({
      Request: SubscriptionId,
      execute: (id) => sql`delete from "graph_subscriptions" where "id" = ${id}`,
    });

    const findStates = SqlSchema.findAll({
      Request: Schema.Array(UserId),
      Result: StateRow,
      execute: (memberIds) => sql`
        select ${stateColumns} from "calendar_sync_states" where ${sql.in("memberId", memberIds)}
      `,
    });

    const upsertState = SqlSchema.findOneOption({
      Request: SaveState,
      Result: Schema.Struct({ memberId: UserId }),
      execute: ({ row, expectedVersion }) => sql`
        insert into "calendar_sync_states" ${sql.insert({ ...row, version: expectedVersion + 1 })}
        on conflict ("memberId") do update set
          "version" = excluded."version",
          "deltaWindowStart" = excluded."deltaWindowStart",
          "deltaCursor" = excluded."deltaCursor",
          "nearReconciledAt" = excluded."nearReconciledAt",
          "farReconciledAt" = excluded."farReconciledAt",
          "failingSince" = excluded."failingSince",
          "failure" = excluded."failure"
        where "calendar_sync_states"."version" = ${expectedVersion}
        returning "memberId"
      `,
    });

    const insertRun = SqlSchema.findOneOption({
      Request: RunClaim,
      Result: Schema.Struct({ key: Schema.String }),
      execute: ({ key, at }) => sql`
        insert into "calendar_schedule_runs" ("key", "startedAt") values (${key}, ${at})
        on conflict ("key") do nothing
        returning "key"
      `,
    });

    const finishRun = SqlSchema.void({
      Request: RunClaim,
      execute: ({ key, at }) => sql`
        update "calendar_schedule_runs" set "completedAt" = ${at}
        where "key" = ${key} and "completedAt" is null
      `,
    });

    return CalendarSyncStore.of({
      subscriptions: findSubscriptions(undefined).pipe(
        Effect.orDie,
        Effect.withSpan("CalendarRepository.subscriptions"),
      ),
      subscriptionsById: (ids) =>
        (ids.length === 0 ? Effect.succeed([]) : findSubscriptionsById(ids)).pipe(
          Effect.orDie,
          Effect.withSpan("CalendarRepository.subscriptionsById"),
        ),
      subscriptionOf: (memberId) =>
        findSubscriptionOf(memberId).pipe(
          Effect.orDie,
          Effect.withSpan("CalendarRepository.subscriptionOf"),
        ),
      saveSubscription: (subscription: StoredSubscription) =>
        upsertSubscription(subscription).pipe(
          Effect.orDie,
          Effect.withSpan("CalendarRepository.saveSubscription"),
        ),
      removeSubscription: (id) =>
        deleteSubscription(id).pipe(
          Effect.orDie,
          Effect.withSpan("CalendarRepository.removeSubscription"),
        ),
      statesOf: (memberIds) =>
        (memberIds.length === 0 ? Effect.succeed([]) : findStates(memberIds)).pipe(
          Effect.map(Arr.map(stateOf)),
          Effect.orDie,
          Effect.withSpan("CalendarRepository.statesOf"),
        ),
      saveState: (state, expectedVersion) =>
        upsertState({ row: rowOfState(state), expectedVersion }).pipe(
          Effect.map((saved) => (Option.isSome(saved) ? "saved" : "stale")),
          Effect.orDie,
          Effect.withSpan("CalendarRepository.saveState"),
        ),
      claimRun: (key, at) =>
        insertRun({ key, at }).pipe(
          Effect.map(Option.isSome),
          Effect.orDie,
          Effect.withSpan("CalendarRepository.claimRun"),
        ),
      completeRun: (key, at) =>
        finishRun({ key, at }).pipe(
          Effect.orDie,
          Effect.withSpan("CalendarRepository.completeRun"),
        ),
    });
  }),
);

export const CalendarRepositoryLayer = Layer.mergeAll(
  CalendarEventRepositoryLayer,
  CalendarSyncRepositoryLayer,
);

import { BotSessionRules, MeetingStore } from "@meeting-assistant/core/meetings";
import type {
  AdHocSend,
  BotSessionWithHistory,
  HistoryEntryRecord,
  MeetingRecord,
  SessionChange,
} from "@meeting-assistant/core/meetings";
import { UserId } from "@meeting-assistant/domain/identity/user";
import {
  BotSessionId,
  BotSessionState,
  HistoryReason,
  MeetingId,
  MeetingLink,
  Platform,
} from "@meeting-assistant/domain/meetings/meeting";
import { Array as Arr, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import type { Statement } from "effect/sql";

const OptionalTime = Schema.OptionFromNullOr(Schema.DateTimeUtcFromDate);

const MeetingRow = Schema.Struct({
  id: MeetingId,
  ownerId: UserId,
  link: MeetingLink,
  platform: Platform,
  startsAt: Schema.DateTimeUtcFromDate,
  endsAt: OptionalTime,
  createdAt: Schema.DateTimeUtcFromDate,
});

type MeetingRow = typeof MeetingRow.Type;

const BotSessionRow = Schema.Struct({
  id: BotSessionId,
  meetingId: MeetingId,
  state: BotSessionState,
  version: Schema.Int,
  attempt: Schema.Int,
  link: MeetingLink,
  notetakerName: Schema.String,
  chatMessage: Schema.String,
  rules: BotSessionRules,
  meetingEndsAt: OptionalTime,
  scheduledFor: Schema.DateTimeUtcFromDate,
  recordingStartedAt: OptionalTime,
  recordingEndedAt: OptionalTime,
  endedAt: OptionalTime,
  createdAt: Schema.DateTimeUtcFromDate,
});

const HistoryEntryRow = Schema.Struct({
  botSessionId: BotSessionId,
  version: Schema.Int,
  at: Schema.DateTimeUtcFromDate,
  state: BotSessionState,
  reason: HistoryReason,
  detail: Schema.OptionFromNullOr(Schema.String),
});

const ReuseWindow = Schema.Struct({
  ownerId: UserId,
  link: MeetingLink,
  from: Schema.DateTimeUtcFromDate,
  to: Schema.DateTimeUtcFromDate,
});

const InsertMeeting = Schema.Struct({
  ownerId: UserId,
  link: MeetingLink,
  platform: Platform,
  startsAt: Schema.DateTimeUtcFromDate,
  createdAt: Schema.DateTimeUtcFromDate,
});

const InsertBotSession = Schema.Struct({
  meetingId: MeetingId,
  state: BotSessionState,
  link: MeetingLink,
  notetakerName: Schema.String,
  chatMessage: Schema.String,
  rules: Schema.fromJsonString(BotSessionRules),
  scheduledFor: Schema.DateTimeUtcFromDate,
  createdAt: Schema.DateTimeUtcFromDate,
});

const OwnedMeeting = Schema.Struct({ ownerId: UserId, id: MeetingId });

const OwnedRange = Schema.Struct({
  ownerId: UserId,
  from: Schema.DateTimeUtcFromDate,
  to: Schema.DateTimeUtcFromDate,
});

const UpdateBotSession = Schema.Struct({
  id: BotSessionId,
  expectedVersion: Schema.Int,
  change: Schema.Struct({
    state: BotSessionState,
    attempt: Schema.optionalKey(Schema.Int),
    recordingStartedAt: Schema.optionalKey(Schema.DateTimeUtcFromDate),
    recordingEndedAt: Schema.optionalKey(Schema.DateTimeUtcFromDate),
    endedAt: Schema.optionalKey(Schema.DateTimeUtcFromDate),
  }),
});

const notBuilt = (method: string) => Effect.die(`MeetingRepository.${method} is not built yet`);

const IdRow = <S extends Schema.Top>(id: S) => Schema.Struct({ id });

const toHistoryEntry = (row: typeof HistoryEntryRow.Type): HistoryEntryRecord => ({
  version: row.version,
  at: row.at,
  state: row.state,
  reason: row.reason,
  detail: row.detail,
});

export const MeetingRepositoryLayer = Layer.effect(
  MeetingStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const selectBotSessions = (condition: Statement.Fragment) => sql`
      select "bot_sessions"."id", "bot_sessions"."meetingId", "bot_sessions"."state",
             "bot_sessions"."version", "bot_sessions"."attempt", "bot_sessions"."link", "bot_sessions"."notetakerName",
             "bot_sessions"."chatMessage", "bot_sessions"."rules",
             "meetings"."endsAt" as "meetingEndsAt", "bot_sessions"."scheduledFor",
             "bot_sessions"."recordingStartedAt", "bot_sessions"."recordingEndedAt",
             "bot_sessions"."endedAt", "bot_sessions"."createdAt"
      from "bot_sessions" join "meetings" on "meetings"."id" = "bot_sessions"."meetingId"
      where ${condition}
      order by "bot_sessions"."createdAt", "bot_sessions"."id"
    `;

    const findReusableMeeting = SqlSchema.findOneOption({
      Request: ReuseWindow,
      Result: IdRow(MeetingId),
      execute: ({ ownerId, link, from, to }) => sql`
        select "id" from (
          select "meetings"."id", "meetings"."startsAt",
                 exists (
                   select 1 from "bot_sessions"
                   where "bot_sessions"."meetingId" = "meetings"."id"
                     and "bot_sessions"."state" in ('scheduled', 'starting', 'in_lobby', 'recording', 'processing')
                 ) as "attended"
          from "meetings"
          where "ownerId" = ${ownerId} and "link" = ${link}
        ) as "candidates"
        where "attended" or ("startsAt" >= ${from} and "startsAt" <= ${to})
        order by "attended" desc, "startsAt" desc, "id"
        limit 1
      `,
    });

    const insertMeeting = SqlSchema.findOne({
      Request: InsertMeeting,
      Result: IdRow(MeetingId),
      execute: (record) => sql`insert into "meetings" ${sql.insert(record)} returning "id"`,
    });

    const findActiveBotSession = SqlSchema.findOneOption({
      Request: MeetingId,
      Result: IdRow(BotSessionId),
      execute: (meetingId) => sql`
        select "id" from "bot_sessions"
        where "meetingId" = ${meetingId}
          and "state" in ('scheduled', 'starting', 'in_lobby', 'recording', 'processing')
      `,
    });

    const insertBotSession = SqlSchema.findOne({
      Request: InsertBotSession,
      Result: IdRow(BotSessionId),
      execute: (record) => sql`insert into "bot_sessions" ${sql.insert(record)} returning "id"`,
    });

    const insertHistoryEntry = SqlSchema.findOne({
      Request: HistoryEntryRow,
      Result: Schema.Struct({ version: Schema.Int }),
      execute: (record) => sql`
        insert into "bot_session_history_entries" ${sql.insert(record)} returning "version"
      `,
    });

    const findOwnedMeeting = SqlSchema.findAll({
      Request: OwnedMeeting,
      Result: MeetingRow,
      execute: ({ ownerId, id }) => sql`
        select "id", "ownerId", "link", "platform", "startsAt", "endsAt", "createdAt"
        from "meetings"
        where "id" = ${id} and "ownerId" = ${ownerId}
      `,
    });

    const findMeetingsInRange = SqlSchema.findAll({
      Request: OwnedRange,
      Result: MeetingRow,
      execute: ({ ownerId, from, to }) => sql`
        select "id", "ownerId", "link", "platform", "startsAt", "endsAt", "createdAt"
        from "meetings"
        where "ownerId" = ${ownerId} and "startsAt" >= ${from} and "startsAt" < ${to}
        order by "startsAt", "id"
      `,
    });

    const findBotSessionsOfMeetings = SqlSchema.findAll({
      Request: Schema.Array(MeetingId),
      Result: BotSessionRow,
      execute: (meetingIds) => selectBotSessions(sql.in("bot_sessions.meetingId", meetingIds)),
    });

    const findBotSession = SqlSchema.findOneOption({
      Request: BotSessionId,
      Result: BotSessionRow,
      execute: (id) => selectBotSessions(sql`"bot_sessions"."id" = ${id}`),
    });

    const findHistoryOfBotSessions = SqlSchema.findAll({
      Request: Schema.Array(BotSessionId),
      Result: HistoryEntryRow,
      execute: (botSessionIds) => sql`
        select "botSessionId", "version", "at", "state", "reason", "detail"
        from "bot_session_history_entries"
        where ${sql.in("botSessionId", botSessionIds)}
        order by "botSessionId", "version"
      `,
    });

    const updateBotSession = SqlSchema.findOneOption({
      Request: UpdateBotSession,
      Result: Schema.Struct({ version: Schema.Int }),
      execute: ({ id, expectedVersion, change }) => sql`
        update "bot_sessions" set ${sql.update(change)}, "version" = "version" + 1
        where "id" = ${id} and "version" = ${expectedVersion}
        returning "version"
      `,
    });

    const findOverdue = SqlSchema.findAll({
      Request: Schema.DateTimeUtcFromDate,
      Result: IdRow(BotSessionId),
      execute: (now) => sql`
        select "id" from "bot_sessions"
        where "state" in ('scheduled', 'starting', 'in_lobby', 'recording', 'processing')
          and ("state" <> 'scheduled' or "scheduledFor" <= ${now})
        order by "scheduledFor", "id"
      `,
    });

    const withBotSessions = Effect.fnUntraced(function* (meetings: ReadonlyArray<MeetingRow>) {
      const sessions = yield* findBotSessionsOfMeetings(meetings.map((meeting) => meeting.id));
      const history = yield* findHistoryOfBotSessions(sessions.map((session) => session.id));
      const historyBySession = Arr.groupBy(history, (entry) => entry.botSessionId);

      const sessionsByMeeting = Arr.groupBy(
        sessions.map((session): BotSessionWithHistory => ({
          ...session,
          target: Option.none(),
          history: (historyBySession[session.id] ?? []).map(toHistoryEntry),
        })),
        (session) => session.meetingId,
      );

      return meetings.map((meeting): MeetingRecord => ({
        ...meeting,
        calendar: Option.none(),
        botSessions: sessionsByMeeting[meeting.id] ?? [],
      }));
    });

    const sendAdHoc = Effect.fnUntraced(function* (request: AdHocSend) {
      yield* sql`select pg_advisory_xact_lock(hashtext(${request.ownerId}), hashtext(${request.link}))`;

      const reuseWidth =
        DateTime.toEpochMillis(request.sentAt) - DateTime.toEpochMillis(request.reuseSince);

      const reusable = yield* findReusableMeeting({
        ownerId: request.ownerId,
        link: request.link,
        from: request.reuseSince,
        to: DateTime.add(request.sentAt, { milliseconds: reuseWidth }),
      });

      const meetingId = Option.isSome(reusable)
        ? reusable.value.id
        : (yield* insertMeeting({
            ownerId: request.ownerId,
            link: request.link,
            platform: request.platform,
            startsAt: request.sentAt,
            createdAt: request.sentAt,
          })).id;

      const active = yield* findActiveBotSession(meetingId);

      if (Option.isSome(active)) {
        return { meetingId, botSessionId: active.value.id, created: false };
      }

      const { id: botSessionId } = yield* insertBotSession({
        meetingId,
        state: "scheduled",
        link: request.link,
        notetakerName: request.notetakerName,
        chatMessage: request.chatMessage,
        rules: request.rules,
        scheduledFor: request.sentAt,
        createdAt: request.sentAt,
      });

      yield* insertHistoryEntry({
        botSessionId,
        version: 0,
        at: request.sentAt,
        state: "scheduled",
        reason: "sent",
        detail: Option.none(),
      });

      return { meetingId, botSessionId, created: true };
    });

    const commitChange = Effect.fnUntraced(function* (
      id: BotSessionId,
      expectedVersion: number,
      change: SessionChange,
    ) {
      const at = yield* DateTime.now;
      const updated = yield* updateBotSession({ id, expectedVersion, change });

      if (Option.isNone(updated)) {
        return "stale" as const;
      }

      yield* insertHistoryEntry({
        botSessionId: id,
        version: updated.value.version,
        at,
        state: change.state,
        reason: change.reason,
        detail: change.detail,
      });

      return "committed" as const;
    });

    return MeetingStore.of({
      sendAdHoc: (request) =>
        sendAdHoc(request).pipe(
          sql.withTransaction,
          Effect.orDie,
          Effect.withSpan("MeetingRepository.sendAdHoc"),
        ),
      findMeeting: (ownerId, id) =>
        findOwnedMeeting({ ownerId, id }).pipe(
          Effect.flatMap(withBotSessions),
          Effect.map(Arr.head),
          Effect.orDie,
          Effect.withSpan("MeetingRepository.findMeeting"),
        ),
      listMeetings: (ownerId, range) =>
        findMeetingsInRange({ ownerId, ...range }).pipe(
          Effect.flatMap(withBotSessions),
          Effect.orDie,
          Effect.withSpan("MeetingRepository.listMeetings"),
        ),
      loadBotSession: (id) =>
        findBotSession(id).pipe(
          Effect.map(Option.map((session) => ({ ...session, target: Option.none() }))),
          Effect.orDie,
          Effect.withSpan("MeetingRepository.loadBotSession"),
        ),
      commitChange: (id, expectedVersion, change) =>
        commitChange(id, expectedVersion, change).pipe(
          sql.withTransaction,
          Effect.orDie,
          Effect.withSpan("MeetingRepository.commitChange"),
        ),
      findOverdue: (now) =>
        findOverdue(now).pipe(
          Effect.map(Arr.map((row) => row.id)),
          Effect.orDie,
          Effect.withSpan("MeetingRepository.findOverdue"),
        ),
      loadCalendarPlan: () => notBuilt("loadCalendarPlan"),
      applyCalendarPlan: () => notBuilt("applyCalendarPlan"),
      planBases: () => notBuilt("planBases"),
      upcomingCalendarMeetingsOf: () => notBuilt("upcomingCalendarMeetingsOf"),
      skip: () => notBuilt("skip"),
      skipsOf: () => notBuilt("skipsOf"),
    });
  }),
);

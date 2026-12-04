import { ICalUId } from "@meeting-assistant/core/calendar";
import {
  BotSessionRules,
  CalendarPlan,
  MeetingStanding,
  MeetingStore,
  standingOf,
} from "@meeting-assistant/core/meetings";
import type {
  AdHocSend,
  BotSessionWithHistory,
  CalendarPlanWrite,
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
  iCalUId: Schema.OptionFromNullOr(ICalUId),
  title: Schema.OptionFromNullOr(Schema.String),
  standing: Schema.OptionFromNullOr(MeetingStanding),
});

type MeetingRow = typeof MeetingRow.Type;

const RecordedMeetingRow = Schema.Struct({
  meetingId: MeetingId,
  title: Schema.OptionFromNullOr(Schema.String),
});

const CalendarTargetJson = Schema.Struct({
  iCalUId: ICalUId,
  startsAt: Schema.DateTimeUtcFromString,
  link: MeetingLink,
  notetakerName: Schema.String,
  chatMessage: Schema.String,
  standing: MeetingStanding,
});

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
  target: Schema.OptionFromNullOr(CalendarTargetJson),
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

const ReadMeeting = Schema.Struct({ reader: UserId, id: MeetingId });

const ReadRange = Schema.Struct({
  reader: UserId,
  from: Schema.DateTimeUtcFromDate,
  to: Schema.DateTimeUtcFromDate,
});

const OwnedRange = Schema.Struct({
  ownerId: UserId,
  from: Schema.DateTimeUtcFromDate,
  to: Schema.DateTimeUtcFromDate,
});

const Window = Schema.Struct({
  from: Schema.DateTimeUtcFromDate,
  to: Schema.DateTimeUtcFromDate,
});

const UpdateBotSession = Schema.Struct({
  id: BotSessionId,
  expectedVersion: Schema.Int,
  change: Schema.Struct({
    state: BotSessionState,
    attempt: Schema.optionalKey(Schema.Int),
    scheduledFor: Schema.optionalKey(Schema.DateTimeUtcFromDate),
    link: Schema.optionalKey(MeetingLink),
    notetakerName: Schema.optionalKey(Schema.String),
    chatMessage: Schema.optionalKey(Schema.String),
    recordingStartedAt: Schema.optionalKey(Schema.DateTimeUtcFromDate),
    recordingEndedAt: Schema.optionalKey(Schema.DateTimeUtcFromDate),
    endedAt: Schema.optionalKey(Schema.DateTimeUtcFromDate),
  }),
});

const LatestBotSessionJson = Schema.Struct({
  id: BotSessionId,
  state: BotSessionState,
  reason: HistoryReason,
  recordingStartedAt: Schema.OptionFromNullOr(Schema.DateTimeUtcFromString),
});

const StoredCalendarMeetingJson = Schema.Struct({
  meetingId: MeetingId,
  ownerId: UserId,
  startsAt: Schema.DateTimeUtcFromString,
  endsAt: Schema.DateTimeUtcFromString,
  link: MeetingLink,
  standing: MeetingStanding,
  notetakerName: Schema.String,
  chatMessage: Schema.String,
  latestBotSession: Schema.OptionFromNullOr(LatestBotSessionJson),
});

const CalendarPlanRow = Schema.Struct({
  version: Schema.Int,
  calendarRevision: Schema.Int,
  organizationVersion: Schema.Int,
  meeting: Schema.OptionFromNullOr(StoredCalendarMeetingJson),
});

const PlanBaseRow = Schema.Struct({
  iCalUId: ICalUId,
  calendarRevision: Schema.Int,
  organizationVersion: Schema.Int,
});

const InsertPlan = Schema.Struct({
  iCalUId: ICalUId,
  version: Schema.Int,
  calendarRevision: Schema.Int,
  organizationVersion: Schema.Int,
  plannedAt: Schema.DateTimeUtcFromDate,
});

const UpdatePlan = Schema.Struct({
  iCalUId: ICalUId,
  expectedVersion: Schema.Int,
  calendarRevision: Schema.Int,
  organizationVersion: Schema.Int,
  plannedAt: Schema.DateTimeUtcFromDate,
});

const PlannedMeeting = Schema.Struct({
  iCalUId: ICalUId,
  meetingId: Schema.OptionFromNullOr(MeetingId),
  startsAt: OptionalTime,
});

const CalendarMeetingFieldsRow = Schema.Struct({
  id: MeetingId,
  startsAt: Schema.DateTimeUtcFromDate,
  link: MeetingLink,
  notetakerName: Schema.String,
  chatMessage: Schema.String,
  standing: MeetingStanding,
});

type CalendarMeetingFields = typeof CalendarMeetingFieldsRow.Type;

const UpsertCalendarMeeting = Schema.Struct({
  source: Schema.Literal("calendar"),
  iCalUId: ICalUId,
  ownerId: UserId,
  link: MeetingLink,
  platform: Platform,
  startsAt: Schema.DateTimeUtcFromDate,
  endsAt: Schema.DateTimeUtcFromDate,
  createdAt: Schema.DateTimeUtcFromDate,
  title: Schema.OptionFromNullOr(Schema.String),
  occurrence: Schema.Boolean,
  organizerName: Schema.OptionFromNullOr(Schema.String),
  organizerEmail: Schema.OptionFromNullOr(Schema.String),
  standing: MeetingStanding,
  notetakerName: Schema.String,
  chatMessage: Schema.String,
});

const MeetingStandingChange = Schema.Struct({ id: MeetingId, standing: MeetingStanding });

const InsertAttendee = Schema.Struct({
  meetingId: MeetingId,
  userId: UserId,
  role: Schema.Literals(["organizer", "attendee"]),
  response: Schema.String,
});

const InsertSkip = Schema.Struct({
  meetingId: MeetingId,
  userId: UserId,
  createdAt: Schema.DateTimeUtcFromDate,
});

const SkipRow = Schema.Struct({ iCalUId: ICalUId, userId: UserId });

const InsertShare = Schema.Struct({
  meetingId: MeetingId,
  userId: UserId,
  sharedBy: UserId,
  createdAt: Schema.DateTimeUtcFromDate,
});

const ShareKey = Schema.Struct({ meetingId: MeetingId, userId: UserId });

const ICalUIdRow = Schema.Struct({ iCalUId: ICalUId });

const IdRow = <S extends Schema.Top>(id: S) => Schema.Struct({ id });

const DeletionTargetRow = Schema.Struct({
  meetingId: MeetingId,
  ownerId: UserId,
  endsAt: OptionalTime,
  botSessions: Schema.Array(Schema.Struct({ id: BotSessionId, state: BotSessionState })),
});

const EndedBefore = Schema.Struct({ cutoff: Schema.DateTimeUtcFromDate, limit: Schema.Int });

const toHistoryEntry = (row: typeof HistoryEntryRow.Type): HistoryEntryRecord => ({
  version: row.version,
  at: row.at,
  state: row.state,
  reason: row.reason,
  detail: row.detail,
});

const toMeetingRecord = (
  { iCalUId, title, standing, ...meeting }: MeetingRow,
  botSessions: ReadonlyArray<BotSessionWithHistory>,
  sharedWith: ReadonlyArray<UserId>,
): MeetingRecord => ({
  ...meeting,
  calendar: Option.zipWith(iCalUId, standing, (id, current) => ({
    iCalUId: id,
    title,
    standing: current,
  })),
  botSessions,
  sharedWith,
});

const readsDifferently = (before: CalendarMeetingFields, after: CalendarMeetingFields) =>
  !DateTime.Equivalence(before.startsAt, after.startsAt) ||
  before.link !== after.link ||
  before.notetakerName !== after.notetakerName ||
  before.chatMessage !== after.chatMessage ||
  before.standing !== after.standing;

export const MeetingRepositoryLayer = Layer.effect(
  MeetingStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const selectBotSessions = (condition: Statement.Fragment) => sql`
      select "bot_sessions"."id", "bot_sessions"."meetingId", "bot_sessions"."state",
             "bot_sessions"."version", "bot_sessions"."attempt", "bot_sessions"."link", "bot_sessions"."notetakerName",
             "bot_sessions"."chatMessage", "bot_sessions"."rules",
             "meetings"."endsAt" as "meetingEndsAt",
             case when "firstEntry"."reason" = 'calendar_scheduled' then json_build_object(
               'iCalUId', "meetings"."iCalUId",
               'startsAt', "meetings"."startsAt",
               'link', "meetings"."link",
               'notetakerName', "meetings"."notetakerName",
               'chatMessage', "meetings"."chatMessage",
               'standing', "meetings"."standing"
             ) end as "target",
             "bot_sessions"."scheduledFor",
             "bot_sessions"."recordingStartedAt", "bot_sessions"."recordingEndedAt",
             "bot_sessions"."endedAt", "bot_sessions"."createdAt"
      from "bot_sessions"
      join "meetings" on "meetings"."id" = "bot_sessions"."meetingId"
      left join "bot_session_history_entries" as "firstEntry"
        on "firstEntry"."botSessionId" = "bot_sessions"."id" and "firstEntry"."version" = 0
      where ${condition}
      order by "bot_sessions"."createdAt", "bot_sessions"."id"
    `;

    const selectMeetings = (condition: Statement.Fragment) => sql`
      select "id", "ownerId", "link", "platform", "startsAt", "endsAt", "createdAt",
             "iCalUId", "title", "standing"
      from "meetings"
      where ${condition}
      order by "startsAt", "id"
    `;

    const readableBy = (reader: string) => sql`(
      "meetings"."ownerId" = ${reader}
      or exists (
        select 1 from "meeting_attendees"
        where "meeting_attendees"."meetingId" = "meetings"."id"
          and "meeting_attendees"."userId" = ${reader}
          and "meeting_attendees"."response" <> 'declined'
      )
      or exists (
        select 1 from "meeting_shares"
        where "meeting_shares"."meetingId" = "meetings"."id"
          and "meeting_shares"."userId" = ${reader}
      )
    )`;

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

    const insertBotSessionUnlessActive = SqlSchema.findOneOption({
      Request: InsertBotSession,
      Result: IdRow(BotSessionId),
      execute: (record) => sql`
        insert into "bot_sessions" ${sql.insert(record)}
        on conflict ("meetingId") where "state" in ('scheduled', 'starting', 'in_lobby', 'recording', 'processing')
        do nothing
        returning "id"
      `,
    });

    const insertHistoryEntry = SqlSchema.findOne({
      Request: HistoryEntryRow,
      Result: Schema.Struct({ version: Schema.Int }),
      execute: (record) => sql`
        insert into "bot_session_history_entries" ${sql.insert(record)} returning "version"
      `,
    });

    const findReadableMeeting = SqlSchema.findAll({
      Request: ReadMeeting,
      Result: MeetingRow,
      execute: ({ reader, id }) => selectMeetings(sql`"id" = ${id} and ${readableBy(reader)}`),
    });

    const findReadableMeetingsInRange = SqlSchema.findAll({
      Request: ReadRange,
      Result: MeetingRow,
      execute: ({ reader, from, to }) =>
        selectMeetings(sql`"startsAt" >= ${from} and "startsAt" < ${to} and ${readableBy(reader)}`),
    });

    const findRecordedMeetings = SqlSchema.findAll({
      Request: UserId,
      Result: RecordedMeetingRow,
      execute: (reader) => sql`
        select "id" as "meetingId", "title" from "meetings"
        where ${readableBy(reader)}
          and exists (
            select 1 from "bot_sessions"
            where "bot_sessions"."meetingId" = "meetings"."id"
              and "bot_sessions"."recordingStartedAt" is not null
          )
        order by "startsAt" desc, "id"
      `,
    });

    const findSharesOfMeetings = SqlSchema.findAll({
      Request: Schema.Array(MeetingId),
      Result: ShareKey,
      execute: (meetingIds) => sql`
        select "meetingId", "userId" from "meeting_shares"
        where ${sql.in("meetingId", meetingIds)}
        order by "meetingId", "createdAt", "userId"
      `,
    });

    const insertShare = SqlSchema.void({
      Request: InsertShare,
      execute: (row) => sql`
        insert into "meeting_shares" ${sql.insert(row)}
        on conflict ("meetingId", "userId") do nothing
      `,
    });

    const deleteShare = SqlSchema.void({
      Request: ShareKey,
      execute: ({ meetingId, userId }) => sql`
        delete from "meeting_shares" where "meetingId" = ${meetingId} and "userId" = ${userId}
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

    const findCalendarPlan = SqlSchema.findOneOption({
      Request: ICalUId,
      Result: CalendarPlanRow,
      execute: (iCalUId) => sql`
        select "calendar_plans"."version", "calendar_plans"."calendarRevision",
               "calendar_plans"."organizationVersion",
               case when "meetings"."id" is not null then json_build_object(
                 'meetingId', "meetings"."id",
                 'ownerId', "meetings"."ownerId",
                 'startsAt', "meetings"."startsAt",
                 'endsAt', "meetings"."endsAt",
                 'link', "meetings"."link",
                 'standing', "meetings"."standing",
                 'notetakerName', "meetings"."notetakerName",
                 'chatMessage', "meetings"."chatMessage",
                 'latestBotSession', "latest"."botSession"
               ) end as "meeting"
        from "calendar_plans"
        left join "meetings" on "meetings"."iCalUId" = "calendar_plans"."iCalUId"
        left join lateral (
          select json_build_object(
                   'id', "bot_sessions"."id",
                   'state', "bot_sessions"."state",
                   'recordingStartedAt', "bot_sessions"."recordingStartedAt",
                   'reason', (
                     select "reason" from "bot_session_history_entries"
                     where "botSessionId" = "bot_sessions"."id"
                     order by "version" desc
                     limit 1
                   )
                 ) as "botSession"
          from "bot_sessions"
          where "bot_sessions"."meetingId" = "meetings"."id"
          order by "bot_sessions"."createdAt" desc, "bot_sessions"."id" desc
          limit 1
        ) as "latest" on true
        where "calendar_plans"."iCalUId" = ${iCalUId}
      `,
    });

    const insertFirstPlan = SqlSchema.findOneOption({
      Request: InsertPlan,
      Result: Schema.Struct({ version: Schema.Int }),
      execute: (row) => sql`
        insert into "calendar_plans" ${sql.insert(row)}
        on conflict ("iCalUId") do nothing
        returning "version"
      `,
    });

    const updatePlan = SqlSchema.findOneOption({
      Request: UpdatePlan,
      Result: Schema.Struct({ version: Schema.Int }),
      execute: ({ iCalUId, expectedVersion, calendarRevision, organizationVersion, plannedAt }) =>
        sql`
          update "calendar_plans" set
            "version" = "version" + 1,
            "calendarRevision" = ${calendarRevision},
            "organizationVersion" = ${organizationVersion},
            "plannedAt" = ${plannedAt}
          where "iCalUId" = ${iCalUId} and "version" = ${expectedVersion}
          returning "version"
        `,
    });

    const recordPlannedMeeting = SqlSchema.void({
      Request: PlannedMeeting,
      execute: ({ iCalUId, meetingId, startsAt }) => sql`
        update "calendar_plans"
        set "meetingId" = ${meetingId}, "startsAt" = coalesce(${startsAt}, "startsAt")
        where "iCalUId" = ${iCalUId}
      `,
    });

    const findCalendarMeeting = SqlSchema.findOneOption({
      Request: ICalUId,
      Result: CalendarMeetingFieldsRow,
      execute: (iCalUId) => sql`
        select "id", "startsAt", "link", "notetakerName", "chatMessage", "standing"
        from "meetings"
        where "iCalUId" = ${iCalUId}
      `,
    });

    const upsertCalendarMeeting = SqlSchema.findOne({
      Request: UpsertCalendarMeeting,
      Result: CalendarMeetingFieldsRow,
      execute: (row) => sql`
        insert into "meetings" ${sql.insert(row)}
        on conflict ("iCalUId") do update set
          "ownerId" = excluded."ownerId",
          "link" = excluded."link",
          "platform" = excluded."platform",
          "startsAt" = excluded."startsAt",
          "endsAt" = excluded."endsAt",
          "title" = excluded."title",
          "occurrence" = excluded."occurrence",
          "organizerName" = excluded."organizerName",
          "organizerEmail" = excluded."organizerEmail",
          "standing" = excluded."standing",
          "notetakerName" = excluded."notetakerName",
          "chatMessage" = excluded."chatMessage"
        returning "id", "startsAt", "link", "notetakerName", "chatMessage", "standing"
      `,
    });

    const updateStanding = SqlSchema.findOne({
      Request: MeetingStandingChange,
      Result: CalendarMeetingFieldsRow,
      execute: ({ id, standing }) => sql`
        update "meetings" set "standing" = ${standing}
        where "id" = ${id}
        returning "id", "startsAt", "link", "notetakerName", "chatMessage", "standing"
      `,
    });

    const deleteAttendees = SqlSchema.void({
      Request: MeetingId,
      execute: (meetingId) => sql`delete from "meeting_attendees" where "meetingId" = ${meetingId}`,
    });

    const insertAttendees = SqlSchema.void({
      Request: Schema.Array(InsertAttendee),
      execute: (rows) => sql`insert into "meeting_attendees" ${sql.insert(rows)}`,
    });

    const findPlanBases = SqlSchema.findAll({
      Request: Window,
      Result: PlanBaseRow,
      execute: ({ from, to }) => sql`
        select "iCalUId", "calendarRevision", "organizationVersion"
        from "calendar_plans"
        where "startsAt" >= ${from} and "startsAt" < ${to}
        order by "startsAt", "iCalUId"
      `,
    });

    const findUpcomingCalendarMeetings = SqlSchema.findAll({
      Request: OwnedRange,
      Result: ICalUIdRow,
      execute: ({ ownerId, from, to }) => sql`
        select "iCalUId" from "meetings"
        where "ownerId" = ${ownerId} and "source" = 'calendar'
          and "endsAt" > ${from} and "startsAt" < ${to}
        order by "startsAt", "iCalUId"
      `,
    });

    const insertSkip = SqlSchema.void({
      Request: InsertSkip,
      execute: (row) => sql`
        insert into "meeting_skips" ${sql.insert(row)}
        on conflict ("meetingId", "userId") do nothing
      `,
    });

    const findSkips = SqlSchema.findAll({
      Request: Schema.Array(ICalUId),
      Result: SkipRow,
      execute: (iCalUIds) => sql`
        select "meetings"."iCalUId", "meeting_skips"."userId"
        from "meeting_skips" join "meetings" on "meetings"."id" = "meeting_skips"."meetingId"
        where ${sql.in("meetings.iCalUId", iCalUIds)}
      `,
    });

    const selectDeletionTargets = (condition: Statement.Fragment, limit: number) => sql`
      select "meetings"."id" as "meetingId", "meetings"."ownerId", "meetings"."endsAt",
             coalesce(
               (
                 select json_agg(
                   json_build_object('id', "bot_sessions"."id", 'state', "bot_sessions"."state")
                   order by "bot_sessions"."createdAt", "bot_sessions"."id"
                 )
                 from "bot_sessions"
                 where "bot_sessions"."meetingId" = "meetings"."id"
               ),
               '[]'::json
             ) as "botSessions"
      from "meetings"
      where ${condition}
      order by "meetings"."createdAt", "meetings"."id"
      limit ${limit}
    `;

    const attended = sql`exists (
      select 1 from "bot_sessions"
      where "bot_sessions"."meetingId" = "meetings"."id"
        and "bot_sessions"."state" in ('scheduled', 'starting', 'in_lobby', 'recording', 'processing')
    )`;

    const findDeletionTarget = SqlSchema.findOneOption({
      Request: MeetingId,
      Result: DeletionTargetRow,
      execute: (id) => selectDeletionTargets(sql`"meetings"."id" = ${id}`, 1),
    });

    const findEndedBefore = SqlSchema.findAll({
      Request: EndedBefore,
      Result: DeletionTargetRow,
      execute: ({ cutoff, limit }) =>
        selectDeletionTargets(
          sql`not ${attended} and coalesce(
            "meetings"."endsAt",
            (select max("bot_sessions"."endedAt") from "bot_sessions" where "bot_sessions"."meetingId" = "meetings"."id"),
            "meetings"."createdAt"
          ) < ${cutoff}`,
          limit,
        ),
    });

    const deleteUnattendedMeeting = SqlSchema.findAll({
      Request: MeetingId,
      Result: IdRow(MeetingId),
      execute: (id) => sql`
        delete from "meetings" where "meetings"."id" = ${id} and not ${attended}
        returning "id"
      `,
    });

    const findMeetingId = SqlSchema.findAll({
      Request: MeetingId,
      Result: IdRow(MeetingId),
      execute: (id) => sql`select "id" from "meetings" where "id" = ${id}`,
    });

    const removeMeeting = Effect.fnUntraced(function* (id: MeetingId) {
      const removed = yield* deleteUnattendedMeeting(id);

      if (Arr.isReadonlyArrayNonEmpty(removed)) {
        return "removed" as const;
      }

      const kept = yield* findMeetingId(id);

      return Arr.isReadonlyArrayNonEmpty(kept) ? ("attended" as const) : ("removed" as const);
    });

    const withDetails = Effect.fnUntraced(function* (meetings: ReadonlyArray<MeetingRow>) {
      const meetingIds = meetings.map((meeting) => meeting.id);
      const sessions = yield* findBotSessionsOfMeetings(meetingIds);
      const history = yield* findHistoryOfBotSessions(sessions.map((session) => session.id));
      const shares = yield* findSharesOfMeetings(meetingIds);
      const historyBySession = Arr.groupBy(history, (entry) => entry.botSessionId);
      const sharesByMeeting = Arr.groupBy(shares, (share) => share.meetingId);

      const sessionsByMeeting = Arr.groupBy(
        sessions.map((session): BotSessionWithHistory => ({
          ...session,
          history: (historyBySession[session.id] ?? []).map(toHistoryEntry),
        })),
        (session) => session.meetingId,
      );

      return meetings.map((meeting) =>
        toMeetingRecord(
          meeting,
          sessionsByMeeting[meeting.id] ?? [],
          (sharesByMeeting[meeting.id] ?? []).map((share) => share.userId),
        ),
      );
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

      const inserted = yield* insertBotSessionUnlessActive({
        meetingId,
        state: "scheduled",
        link: request.link,
        notetakerName: request.notetakerName,
        chatMessage: request.chatMessage,
        rules: request.rules,
        scheduledFor: request.sentAt,
        createdAt: request.sentAt,
      });

      if (Option.isNone(inserted)) {
        const concurrent = yield* findActiveBotSession(meetingId);

        return {
          meetingId,
          botSessionId: (yield* Effect.fromOption(concurrent)).id,
          created: false,
        };
      }

      const botSessionId = inserted.value.id;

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

    const claimPlan = (write: CalendarPlanWrite) =>
      Option.match(write.expectedVersion, {
        onNone: () =>
          insertFirstPlan({
            iCalUId: write.iCalUId,
            version: 1,
            plannedAt: write.at,
            ...write.basis,
          }),
        onSome: (expectedVersion) =>
          updatePlan({
            iCalUId: write.iCalUId,
            expectedVersion,
            plannedAt: write.at,
            ...write.basis,
          }),
      });

    const writeMeeting = Effect.fnUntraced(function* (
      write: CalendarPlanWrite,
      before: Option.Option<CalendarMeetingFields>,
    ) {
      if (CalendarPlan.guards.NotAMeeting(write.plan)) {
        const standing = standingOf(write.plan);

        if (Option.isNone(before) || before.value.standing === standing) {
          return before;
        }

        return Option.some(yield* updateStanding({ id: before.value.id, standing }));
      }

      const plan = write.plan;

      const meeting = yield* upsertCalendarMeeting({
        source: "calendar",
        iCalUId: write.iCalUId,
        ownerId: plan.ownerId,
        link: plan.link,
        platform: plan.platform,
        startsAt: plan.startsAt,
        endsAt: plan.endsAt,
        createdAt: write.at,
        title: plan.title,
        occurrence: plan.occurrence,
        organizerName: Option.map(plan.organizer, (organizer) => organizer.name),
        organizerEmail: Option.map(plan.organizer, (organizer) => organizer.address),
        standing: plan.standing,
        notetakerName: plan.notetakerName,
        chatMessage: plan.chatMessage,
      });

      yield* deleteAttendees(meeting.id);

      if (Arr.isReadonlyArrayNonEmpty(plan.attendees)) {
        yield* insertAttendees(
          plan.attendees.map((attendee) => ({ meetingId: meeting.id, ...attendee })),
        );
      }

      return Option.some(meeting);
    });

    const scheduleBotSession = Effect.fnUntraced(function* (
      write: CalendarPlanWrite,
      meeting: CalendarMeetingFields,
    ) {
      if (!CalendarPlan.guards.CalendarMeeting(write.plan) || Option.isNone(write.newBotSession)) {
        return Option.none<BotSessionId>();
      }

      const inserted = yield* insertBotSessionUnlessActive({
        meetingId: meeting.id,
        state: "scheduled",
        link: meeting.link,
        notetakerName: meeting.notetakerName,
        chatMessage: meeting.chatMessage,
        rules: write.newBotSession.value.rules,
        scheduledFor: write.newBotSession.value.scheduledFor,
        createdAt: write.at,
      });

      if (Option.isNone(inserted)) {
        return Option.none<BotSessionId>();
      }

      yield* insertHistoryEntry({
        botSessionId: inserted.value.id,
        version: 0,
        at: write.at,
        state: "scheduled",
        reason: "calendar_scheduled",
        detail: Option.none(),
      });

      return Option.some(inserted.value.id);
    });

    const botSessionToWake = Effect.fnUntraced(function* (
      write: CalendarPlanWrite,
      before: Option.Option<CalendarMeetingFields>,
      meeting: CalendarMeetingFields,
    ) {
      const created = yield* scheduleBotSession(write, meeting);

      if (Option.isSome(created)) {
        return created;
      }

      if (!Option.exists(before, (stored) => readsDifferently(stored, meeting))) {
        return Option.none<BotSessionId>();
      }

      return Option.map(yield* findActiveBotSession(meeting.id), ({ id }) => id);
    });

    const applyCalendarPlan = Effect.fnUntraced(function* (write: CalendarPlanWrite) {
      const claimed = yield* claimPlan(write);

      if (Option.isNone(claimed)) {
        return "stale" as const;
      }

      const before = yield* findCalendarMeeting(write.iCalUId);
      const meeting = yield* writeMeeting(write, before);

      const wake = Option.isSome(meeting)
        ? yield* botSessionToWake(write, before, meeting.value)
        : Option.none<BotSessionId>();

      const meetingId = Option.map(meeting, ({ id }) => id);

      yield* recordPlannedMeeting({
        iCalUId: write.iCalUId,
        meetingId,
        startsAt: Option.orElse(write.startsAt, () =>
          Option.map(meeting, ({ startsAt }) => startsAt),
        ),
      });

      return { meetingId, wake };
    });

    const skipsOf = Effect.fnUntraced(function* (iCalUIds: ReadonlyArray<ICalUId>) {
      const rows = yield* findSkips(iCalUIds);
      const skips = new Map<ICalUId, Set<UserId>>();

      for (const { iCalUId, userId } of rows) {
        skips.set(iCalUId, (skips.get(iCalUId) ?? new Set()).add(userId));
      }

      return skips;
    });

    return MeetingStore.of({
      sendAdHoc: (request) =>
        sendAdHoc(request).pipe(
          sql.withTransaction,
          Effect.orDie,
          Effect.withSpan("MeetingRepository.sendAdHoc"),
        ),
      findMeeting: (reader, id) =>
        findReadableMeeting({ reader, id }).pipe(
          Effect.flatMap(withDetails),
          Effect.map(Arr.head),
          Effect.orDie,
          Effect.withSpan("MeetingRepository.findMeeting"),
        ),
      listMeetings: (reader, range) =>
        findReadableMeetingsInRange({ reader, ...range }).pipe(
          Effect.flatMap(withDetails),
          Effect.orDie,
          Effect.withSpan("MeetingRepository.listMeetings"),
        ),
      listRecordedMeetings: (reader) =>
        findRecordedMeetings(reader).pipe(
          Effect.orDie,
          Effect.withSpan("MeetingRepository.listRecordedMeetings"),
        ),
      share: ({ meetingId, memberId, sharedBy, at }) =>
        insertShare({ meetingId, userId: memberId, sharedBy, createdAt: at }).pipe(
          Effect.orDie,
          Effect.withSpan("MeetingRepository.share"),
        ),
      unshare: (meetingId, memberId) =>
        deleteShare({ meetingId, userId: memberId }).pipe(
          Effect.orDie,
          Effect.withSpan("MeetingRepository.unshare"),
        ),
      loadBotSession: (id) =>
        findBotSession(id).pipe(Effect.orDie, Effect.withSpan("MeetingRepository.loadBotSession")),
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
      loadCalendarPlan: (iCalUId) =>
        findCalendarPlan(iCalUId).pipe(
          Effect.map(
            Option.map(({ version, calendarRevision, organizationVersion, meeting }) => ({
              version,
              basis: { calendarRevision, organizationVersion },
              meeting,
            })),
          ),
          Effect.orDie,
          Effect.withSpan("MeetingRepository.loadCalendarPlan"),
        ),
      applyCalendarPlan: (write) =>
        applyCalendarPlan(write).pipe(
          sql.withTransaction,
          Effect.orDie,
          Effect.withSpan("MeetingRepository.applyCalendarPlan"),
        ),
      planBases: (window) =>
        findPlanBases(window).pipe(Effect.orDie, Effect.withSpan("MeetingRepository.planBases")),
      upcomingCalendarMeetingsOf: (ownerId, window) =>
        findUpcomingCalendarMeetings({ ownerId, ...window }).pipe(
          Effect.map(Arr.map((row) => row.iCalUId)),
          Effect.orDie,
          Effect.withSpan("MeetingRepository.upcomingCalendarMeetingsOf"),
        ),
      skip: (meetingId, userId, at) =>
        insertSkip({ meetingId, userId, createdAt: at }).pipe(
          Effect.orDie,
          Effect.withSpan("MeetingRepository.skip"),
        ),
      findDeletionTarget: (id) =>
        findDeletionTarget(id).pipe(
          Effect.orDie,
          Effect.withSpan("MeetingRepository.findDeletionTarget"),
        ),
      findEndedBefore: (cutoff, limit) =>
        findEndedBefore({ cutoff, limit }).pipe(
          Effect.orDie,
          Effect.withSpan("MeetingRepository.findEndedBefore"),
        ),
      removeMeeting: (id) =>
        removeMeeting(id).pipe(Effect.orDie, Effect.withSpan("MeetingRepository.removeMeeting")),
      skipsOf: (iCalUIds) =>
        skipsOf(iCalUIds).pipe(Effect.orDie, Effect.withSpan("MeetingRepository.skipsOf")),
    });
  }),
);

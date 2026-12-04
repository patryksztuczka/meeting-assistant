import { TranscriptStore } from "@meeting-assistant/core/transcripts";
import type { NewTranscript } from "@meeting-assistant/core/transcripts";
import { BotSessionId, MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import {
  SearchQuery,
  Segment,
  TranscriptId,
} from "@meeting-assistant/domain/transcripts/transcript";
import { Effect, Layer, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

const Speakers = Schema.Array(Schema.String);

const SegmentRows = Schema.Array(Segment);

const UpsertTranscript = Schema.Struct({
  meetingId: MeetingId,
  botSessionId: BotSessionId,
  recordingStartedAt: Schema.DateTimeUtcFromDate,
  speakers: Schema.fromJsonString(Speakers),
  createdAt: Schema.DateTimeUtcFromDate,
});

const InsertSegments = Schema.Struct({
  transcriptId: TranscriptId,
  segments: Schema.fromJsonString(SegmentRows),
});

const TranscriptRow = Schema.Struct({
  id: TranscriptId,
  meetingId: MeetingId,
  botSessionId: BotSessionId,
  recordingStartedAt: Schema.DateTimeUtcFromDate,
  speakers: Speakers,
  segments: SegmentRows,
  createdAt: Schema.DateTimeUtcFromDate,
});

const SearchSegments = Schema.Struct({
  meetingIds: Schema.fromJsonString(Schema.Array(MeetingId)),
  query: SearchQuery,
  from: Schema.OptionFromNullOr(Schema.DateTimeUtcFromDate),
  to: Schema.OptionFromNullOr(Schema.DateTimeUtcFromDate),
  speaker: Schema.OptionFromNullOr(Schema.String),
  limit: Schema.Int,
});

const FoundSegmentRow = Schema.Struct({
  meetingId: MeetingId,
  speaker: Schema.String,
  at: Schema.DateTimeUtcFromDate,
  startMs: Schema.Int,
  snippet: Schema.String,
});

export const TranscriptRepositoryLayer = Layer.effect(
  TranscriptStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const upsertTranscript = SqlSchema.findOne({
      Request: UpsertTranscript,
      Result: Schema.Struct({ id: TranscriptId }),
      execute: (row) => sql`
        insert into "transcripts" ("meetingId", "botSessionId", "recordingStartedAt", "speakers", "createdAt")
        values (${row.meetingId}, ${row.botSessionId}, ${row.recordingStartedAt}, ${row.speakers}::jsonb, ${row.createdAt})
        on conflict ("botSessionId") do update set
          "meetingId" = excluded."meetingId",
          "recordingStartedAt" = excluded."recordingStartedAt",
          "speakers" = excluded."speakers",
          "createdAt" = excluded."createdAt"
        returning "id"
      `,
    });

    const insertSegments = SqlSchema.findAll({
      Request: InsertSegments,
      Result: Schema.Struct({}),
      execute: ({ transcriptId, segments }) => sql`
        insert into "transcript_segments" ("transcriptId", "position", "speaker", "startMs", "endMs", "text")
        select ${transcriptId}, "s"."position" - 1, "s"."speaker", "s"."startMs", "s"."endMs", "s"."text"
        from rows from (
          jsonb_to_recordset(${segments}::jsonb)
            as ("speaker" text, "startMs" integer, "endMs" integer, "text" text)
        ) with ordinality as "s" ("speaker", "startMs", "endMs", "text", "position")
      `,
    });

    const findLatest = SqlSchema.findOneOption({
      Request: MeetingId,
      Result: TranscriptRow,
      execute: (meetingId) => sql`
        select
          "t"."id", "t"."meetingId", "t"."botSessionId", "t"."recordingStartedAt", "t"."speakers", "t"."createdAt",
          coalesce(
            (
              select jsonb_agg(
                jsonb_build_object('speaker', "s"."speaker", 'startMs', "s"."startMs", 'endMs', "s"."endMs", 'text', "s"."text")
                order by "s"."position"
              )
              from "transcript_segments" "s"
              where "s"."transcriptId" = "t"."id"
            ),
            '[]'::jsonb
          ) as "segments"
        from "transcripts" "t"
        where "t"."meetingId" = ${meetingId}
        order by "t"."createdAt" desc, "t"."id" desc
        limit 1
      `,
    });

    const searchSegments = SqlSchema.findAll({
      Request: SearchSegments,
      Result: FoundSegmentRow,
      execute: ({ meetingIds, query, from, to, speaker, limit }) => sql`
        with "latest" as (
          select distinct on ("meetingId") "id", "meetingId", "recordingStartedAt"
          from "transcripts"
          where "meetingId" in (
            select "value"::uuid from jsonb_array_elements_text(${meetingIds}::jsonb)
          )
          order by "meetingId", "createdAt" desc, "id" desc
        ),
        "matched" as (
          select "latest"."meetingId", "s"."position", "s"."speaker", "s"."startMs", "s"."text",
                 "latest"."recordingStartedAt" + "s"."startMs" * interval '1 millisecond' as "at"
          from "latest"
          join "transcript_segments" as "s" on "s"."transcriptId" = "latest"."id"
          where "s"."searchVector" @@ websearch_to_tsquery('simple_unaccent', ${query})
        ),
        "page" as (
          select * from "matched"
          where ${sql.and([
            from === null ? sql`true` : sql`"at" >= ${from}`,
            to === null ? sql`true` : sql`"at" < ${to}`,
            speaker === null
              ? sql`true`
              : sql`to_tsvector('simple_unaccent', "speaker") @@ plainto_tsquery('simple_unaccent', ${speaker})`,
          ])}
          order by "at" desc, "meetingId", "position"
          limit ${limit}
        )
        select "meetingId", "speaker", "at", "startMs",
               ts_headline(
                 'simple_unaccent', "text", websearch_to_tsquery('simple_unaccent', ${query}),
                 'StartSel=**, StopSel=**, MaxWords=25, MinWords=10, ShortWord=0, MaxFragments=2, FragmentDelimiter=" … "'
               ) as "snippet"
        from "page"
        order by "at" desc, "meetingId", "position"
      `,
    });

    const replace = (transcript: NewTranscript) =>
      Effect.gen(function* () {
        const { id } = yield* upsertTranscript(transcript);
        yield* sql`delete from "transcript_segments" where "transcriptId" = ${id}`;
        yield* insertSegments({ transcriptId: id, segments: transcript.segments });

        return id;
      }).pipe(sql.withTransaction);

    const deleteForMeeting = SqlSchema.void({
      Request: MeetingId,
      execute: (meetingId) => sql`delete from "transcripts" where "meetingId" = ${meetingId}`,
    });

    return TranscriptStore.of({
      replace: (transcript) =>
        replace(transcript).pipe(Effect.orDie, Effect.withSpan("TranscriptRepository.replace")),
      findLatestForMeeting: (meetingId) =>
        findLatest(meetingId).pipe(
          Effect.orDie,
          Effect.withSpan("TranscriptRepository.findLatestForMeeting"),
        ),
      deleteForMeeting: (meetingId) =>
        deleteForMeeting(meetingId).pipe(
          Effect.orDie,
          Effect.withSpan("TranscriptRepository.deleteForMeeting"),
        ),
      search: (search) =>
        searchSegments(search).pipe(Effect.orDie, Effect.withSpan("TranscriptRepository.search")),
    });
  }),
);

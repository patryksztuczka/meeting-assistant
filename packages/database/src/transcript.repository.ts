import { TranscriptStore } from "@meeting-assistant/core/transcripts";
import type { NewTranscript } from "@meeting-assistant/core/transcripts";
import { BotSessionId, MeetingId } from "@meeting-assistant/domain/meetings/meeting";
import { Segment, TranscriptId } from "@meeting-assistant/domain/transcripts/transcript";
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
    });
  }),
);

import { Schema } from "effect";

import { BotSessionId, MeetingLink } from "./meeting.ts";

export const BOT_PROTOCOL_VERSION = 1;

export const BOT_REPORT_HOST = "bot-session.internal";

export const BOT_REPORT_ORIGIN = `http://${BOT_REPORT_HOST}`;

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const CountFromString = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
);

export const Attempt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

const AttemptFromString = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
);

export const BotLaunch = Schema.Struct({
  protocol: CountFromString,
  botSessionId: BotSessionId,
  attempt: AttemptFromString,
  meetingLink: MeetingLink,
  notetakerName: Schema.NonEmptyString,
  chatMessage: Schema.String,
  lobbyDeadline: Schema.DateTimeUtcFromString,
  aloneLimitSeconds: CountFromString,
  recordUntil: Schema.DateTimeUtcFromString,
  chunkSeconds: CountFromString,
  reportOrigin: Schema.String,
}).pipe(
  Schema.encodeKeys({
    protocol: "BOT_PROTOCOL",
    botSessionId: "BOT_SESSION_ID",
    attempt: "BOT_ATTEMPT",
    meetingLink: "MEETING_LINK",
    notetakerName: "NOTETAKER_NAME",
    chatMessage: "CHAT_MESSAGE",
    lobbyDeadline: "LOBBY_DEADLINE",
    aloneLimitSeconds: "ALONE_LIMIT_SECONDS",
    recordUntil: "RECORD_UNTIL",
    chunkSeconds: "CHUNK_SECONDS",
    reportOrigin: "REPORT_ORIGIN",
  }),
);

export type BotLaunch = typeof BotLaunch.Type;

export const LeaveReason = Schema.Literals([
  "alone",
  "meeting_ended",
  "record_until",
  "stop_signal",
  "removed",
]);

export type LeaveReason = typeof LeaveReason.Type;

export const NotAdmittedReason = Schema.Literals(["lobby_timeout", "no_one_responded", "denied"]);

export type NotAdmittedReason = typeof NotAdmittedReason.Type;

export const BotReport = Schema.TaggedUnion({
  Ready: { botVersion: Schema.String },
  Joining: {},
  InLobby: {},
  Admitted: { recordingStartedAt: Schema.DateTimeUtcFromString },
  Heartbeat: { participants: Count, lastChunkSeq: Schema.NullOr(Count) },
  Left: { reason: LeaveReason },
  NotAdmitted: { reason: Schema.optional(NotAdmittedReason) },
  Failed: { reason: Schema.String, message: Schema.String },
});

export type BotReport = typeof BotReport.Type;

export const BotReportEnvelope = Schema.Struct({
  protocol: Count,
  attempt: Attempt,
  seq: Count,
  at: Schema.DateTimeUtcFromString,
  report: BotReport,
});

export type BotReportEnvelope = typeof BotReportEnvelope.Type;

export const RecordingPartPath = Schema.Struct({
  attempt: AttemptFromString,
  seq: CountFromString,
});

export type RecordingPartPath = typeof RecordingPartPath.Type;

export const AudioChunkHeaders = Schema.Struct({
  startedAt: Schema.DateTimeUtcFromString,
  durationMs: CountFromString,
}).pipe(Schema.encodeKeys({ startedAt: "x-started-at", durationMs: "x-duration-ms" }));

export type AudioChunkHeaders = typeof AudioChunkHeaders.Type;

export const SpeakerTurn = Schema.Struct({
  at: Schema.DateTimeUtcFromString,
  speaker: Schema.String,
  speaking: Schema.Boolean,
});

export type SpeakerTurn = typeof SpeakerTurn.Type;

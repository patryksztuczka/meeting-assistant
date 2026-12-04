import { UserId } from "@meeting-assistant/domain/identity/user";
import { BotLaunch, BotReportEnvelope } from "@meeting-assistant/domain/meetings/bot-protocol";
import { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Schema } from "effect";
import type { DateTime, Option } from "effect";

import type { BotSessionRecord, SessionChange } from "./meeting.store.ts";

export const TranscriptionOutcome = Schema.TaggedUnion({
  Transcribed: {},
  TranscriptionFailed: {
    reason: Schema.Literals(["empty_recording", "transcription_failed"]),
    detail: Schema.String,
  },
});

export type TranscriptionOutcome = typeof TranscriptionOutcome.Type;

export const BotSessionMessage = Schema.TaggedUnion({
  Arm: { botSessionId: BotSessionId },
  Wake: {},
  Cancel: { botSessionId: BotSessionId, by: UserId },
  TranscriptionFinished: { botSessionId: BotSessionId, outcome: TranscriptionOutcome },
  BotReported: { envelope: BotReportEnvelope },
});

export type BotSessionMessage = typeof BotSessionMessage.Type;

export type MailboxMessage = Extract<
  BotSessionMessage,
  { readonly _tag: "Arm" | "Cancel" | "TranscriptionFinished" }
>;

const OptionalTime = Schema.OptionFromNullOr(Schema.DateTimeUtcFromString);

export const DriverMemory = Schema.Struct({
  botSessionId: BotSessionId,
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  attemptStartedAt: OptionalTime,
  lastReportAt: OptionalTime,
  lastReportSeq: Schema.Int,
  restarts: Schema.Array(Schema.DateTimeUtcFromString),
  stopRequestedAt: OptionalTime,
  transcriptionRequestedAt: OptionalTime,
});

export type DriverMemory = typeof DriverMemory.Type;

export interface Observed {
  readonly botRunning: boolean;
  readonly now: DateTime.Utc;
}

export interface StepInput {
  readonly session: BotSessionRecord;
  readonly memory: DriverMemory;
  readonly observed: Observed;
  readonly message: BotSessionMessage;
}

export const BotCommand = Schema.TaggedUnion({
  StartBot: { launch: BotLaunch },
  StopBot: {},
  KillBot: {},
  RequestTranscription: {},
});

export type BotCommand = typeof BotCommand.Type;

export interface Step {
  readonly change: Option.Option<SessionChange>;
  readonly memory: DriverMemory;
  readonly commands: ReadonlyArray<BotCommand>;
  readonly wakeAt: Option.Option<DateTime.Utc>;
}

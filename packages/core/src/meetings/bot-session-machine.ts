import { UserId } from "@meeting-assistant/domain/identity/user";
import {
  Attempt,
  BOT_PROTOCOL_VERSION,
  BOT_REPORT_ORIGIN,
  BotLaunch,
  BotReport,
  BotReportEnvelope,
} from "@meeting-assistant/domain/meetings/bot-protocol";
import type { LeaveReason } from "@meeting-assistant/domain/meetings/bot-protocol";
import type { BotSessionState, HistoryReason } from "@meeting-assistant/domain/meetings/meeting";
import { DateTime, Duration, Option, Schema } from "effect";

import { botSessionTiming } from "./bot-session-timing.ts";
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
  Wake: {},
  Cancel: { by: UserId },
  TranscriptionFinished: { outcome: TranscriptionOutcome },
  BotReported: { envelope: BotReportEnvelope },
  UnknownReport: {
    attempt: Attempt,
    seq: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    tag: Schema.String,
  },
});

export type BotSessionMessage = typeof BotSessionMessage.Type;

export type MailboxMessage = Extract<
  BotSessionMessage,
  { readonly _tag: "Wake" | "Cancel" | "TranscriptionFinished" }
>;

const OptionalTime = Schema.OptionFromNullOr(Schema.DateTimeUtcFromString);

export const DriverMemory = Schema.Struct({
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  attemptStartedAt: OptionalTime,
  lastReportAt: OptionalTime,
  lastReportSeq: Schema.Int,
  restarts: Schema.Array(Schema.DateTimeUtcFromString),
  stopRequestedAt: OptionalTime,
  transcriptionRequestedAt: OptionalTime,
  waitingSince: OptionalTime,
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
  CheckCalendar: {},
});

export type BotCommand = typeof BotCommand.Type;

export type Receipt = "accepted" | "stale_attempt" | "unknown_report" | "unknown_session";

export interface Step {
  readonly change: Option.Option<SessionChange>;
  readonly memory: DriverMemory;
  readonly commands: ReadonlyArray<BotCommand>;
  readonly wakeAt: Option.Option<DateTime.Utc>;
  readonly receipt: Receipt;
}

type Settled = Omit<Step, "receipt">;

const ENDED_STATES: ReadonlyArray<BotSessionState> = [
  "done",
  "not_admitted",
  "failed",
  "cancelled",
];

const CANCELLABLE_STATES: ReadonlyArray<BotSessionState> = [
  "scheduled",
  "starting",
  "in_lobby",
  "recording",
];

export const isEnded = (state: BotSessionState): boolean => ENDED_STATES.includes(state);

export const isCancellable = (state: BotSessionState): boolean =>
  CANCELLABLE_STATES.includes(state);

export const rebuiltMemory = (session: BotSessionRecord, now: DateTime.Utc): DriverMemory => ({
  attempt: session.attempt,
  attemptStartedAt: Option.some(now),
  lastReportAt: Option.none(),
  lastReportSeq: -1,
  restarts: [],
  stopRequestedAt: Option.none(),
  transcriptionRequestedAt: Option.none(),
  waitingSince: Option.none(),
});

export const memoryFor = (
  kept: Option.Option<DriverMemory>,
  session: BotSessionRecord,
  now: DateTime.Utc,
): DriverMemory =>
  Option.match(
    Option.filter(kept, (memory) => memory.attempt >= session.attempt),
    {
      onNone: () => rebuiltMemory(session, now),
      onSome: (memory) => memory,
    },
  );

interface Decision {
  readonly change: Option.Option<SessionChange>;
  readonly memory: DriverMemory;
  readonly commands: ReadonlyArray<BotCommand>;
}

type ChangeFields = Partial<Omit<SessionChange, "state" | "reason">>;

const stopBot = BotCommand.cases.StopBot.make({});

const killBot = BotCommand.cases.KillBot.make({});

const requestTranscription = BotCommand.cases.RequestTranscription.make({});

const keep = (memory: DriverMemory): Decision => ({
  change: Option.none(),
  memory,
  commands: [],
});

const moveTo = (
  state: BotSessionState,
  reason: HistoryReason,
  memory: DriverMemory,
  fields: ChangeFields = {},
  commands: ReadonlyArray<BotCommand> = [],
): Decision => ({
  change: Option.some({ state, reason, detail: Option.none(), ...fields }),
  memory,
  commands,
});

const reached = (now: DateTime.Utc, moment: DateTime.Utc): boolean =>
  DateTime.isGreaterThanOrEqualTo(now, moment);

const after = (moment: DateTime.Utc, duration: Duration.Duration): DateTime.Utc =>
  DateTime.addDuration(moment, duration);

const isWaitingToJoin = (state: BotSessionState): boolean =>
  state === "starting" || state === "in_lobby";

const lobbyDeadline = (session: BotSessionRecord, memory: DriverMemory): DateTime.Utc => {
  const waitingSince = Option.getOrElse(memory.waitingSince, () => session.scheduledFor);
  const timeout = after(waitingSince, session.rules.lobbyTimeout);

  return Option.match(session.meetingEndsAt, {
    onNone: () => timeout,
    onSome: (meetingEnd) => DateTime.min(timeout, meetingEnd),
  });
};

const recordUntil = (session: BotSessionRecord): Option.Option<DateTime.Utc> =>
  Option.map(session.recordingStartedAt, (startedAt) =>
    after(startedAt, session.rules.leaveRules.recordLimit),
  );

const launchFor = (session: BotSessionRecord, memory: DriverMemory): BotLaunch => {
  const deadline = lobbyDeadline(session, memory);

  return {
    protocol: BOT_PROTOCOL_VERSION,
    botSessionId: session.id,
    attempt: memory.attempt,
    meetingLink: session.link,
    notetakerName: session.notetakerName,
    chatMessage: session.chatMessage,
    lobbyDeadline: deadline,
    aloneLimitSeconds: Math.round(Duration.toSeconds(session.rules.leaveRules.aloneLimit)),
    recordUntil: Option.getOrElse(recordUntil(session), () =>
      after(deadline, session.rules.leaveRules.recordLimit),
    ),
    chunkSeconds: Math.round(Duration.toSeconds(botSessionTiming.chunkLength)),
    reportOrigin: BOT_REPORT_ORIGIN,
  };
};

const startAttempt = (memory: DriverMemory, now: DateTime.Utc): DriverMemory => ({
  ...memory,
  attempt: memory.attempt + 1,
  attemptStartedAt: Option.some(now),
  lastReportAt: Option.none(),
  lastReportSeq: -1,
  stopRequestedAt: Option.none(),
  waitingSince: Option.some(Option.getOrElse(memory.waitingSince, () => now)),
});

const startBot = (session: BotSessionRecord, memory: DriverMemory): BotCommand =>
  BotCommand.cases.StartBot.make({ launch: launchFor(session, memory) });

const askToLeave = (memory: DriverMemory, observed: Observed): Decision =>
  observed.botRunning && Option.isNone(memory.stopRequestedAt)
    ? {
        change: Option.none(),
        memory: { ...memory, stopRequestedAt: Option.some(observed.now) },
        commands: [stopBot],
      }
    : keep(memory);

const endAndLeave = (
  state: BotSessionState,
  reason: HistoryReason,
  fields: ChangeFields,
  memory: DriverMemory,
  observed: Observed,
): Decision => {
  const leaving = askToLeave(memory, observed);

  return moveTo(state, reason, leaving.memory, fields, leaving.commands);
};

const leftReason = (reason: LeaveReason, memory: DriverMemory): HistoryReason => {
  switch (reason) {
    case "alone":
      return "left_alone";
    case "meeting_ended":
      return "meeting_ended";
    case "record_until":
      return "record_limit";
    case "stop_signal":
      return Option.isSome(memory.stopRequestedAt) ? "record_limit" : "stop_requested";
    case "removed":
      return "stop_requested";
  }
};

const cancel = ({ session, memory, observed }: StepInput): Decision => {
  if (!isCancellable(session.state)) {
    return keep(memory);
  }

  const fields: ChangeFields =
    session.state === "recording"
      ? { endedAt: observed.now, recordingEndedAt: observed.now }
      : { endedAt: observed.now };

  return endAndLeave("cancelled", "cancelled_by_owner", fields, memory, observed);
};

const finishTranscription = (
  { session, memory, observed }: StepInput,
  outcome: TranscriptionOutcome,
): Decision => {
  if (session.state !== "processing") {
    return keep(memory);
  }

  return TranscriptionOutcome.match(outcome, {
    Transcribed: () => moveTo("done", "transcribed", memory, { endedAt: observed.now }),
    TranscriptionFailed: ({ reason, detail }) =>
      moveTo("failed", reason, memory, { detail: Option.some(detail), endedAt: observed.now }),
  });
};

const onReport = ({ session, memory, observed }: StepInput, report: BotReport): Decision => {
  const { now } = observed;
  const { state } = session;
  const waitingToJoin = isWaitingToJoin(state);
  const rejoining = state === "recording" && Option.isSome(memory.waitingSince);

  return BotReport.match(report, {
    Ready: () => keep(memory),
    Joining: () => keep(memory),
    Heartbeat: () => keep(memory),
    InLobby: () =>
      state === "starting" ? moveTo("in_lobby", "lobby_reached", memory) : keep(memory),
    Admitted: ({ recordingStartedAt }) => {
      const admitted = { ...memory, waitingSince: Option.none() };

      if (waitingToJoin) {
        return moveTo("recording", "admitted", admitted, { recordingStartedAt });
      }

      return rejoining
        ? moveTo("recording", "rejoined", admitted, {
            detail: Option.some(`attempt ${memory.attempt}`),
          })
        : keep(memory);
    },
    Left: ({ reason }) => {
      if (state === "recording") {
        return moveTo("processing", leftReason(reason, memory), memory, { recordingEndedAt: now });
      }

      return waitingToJoin
        ? moveTo("not_admitted", leftReason(reason, memory), memory, { endedAt: now })
        : keep(memory);
    },
    NotAdmitted: () => {
      if (waitingToJoin) {
        return moveTo("not_admitted", "lobby_timeout", memory, { endedAt: now });
      }

      return rejoining
        ? moveTo("processing", "lobby_timeout", memory, { recordingEndedAt: now })
        : keep(memory);
    },
    Failed: ({ message }) => {
      const detail = Option.some(message);

      if (waitingToJoin) {
        return moveTo("failed", "join_failed", memory, { detail, endedAt: now });
      }

      return state === "recording"
        ? moveTo("processing", "join_failed", memory, { detail, recordingEndedAt: now })
        : keep(memory);
    },
  });
};

interface Heard {
  readonly attempt: number;
  readonly seq: number;
}

const isStale = (heard: Heard, memory: DriverMemory): boolean => heard.attempt < memory.attempt;

const heardFrom = (
  heard: Heard,
  memory: DriverMemory,
  now: DateTime.Utc,
): Option.Option<DriverMemory> => {
  const seen = heard.attempt === memory.attempt && heard.seq <= memory.lastReportSeq;

  if (isStale(heard, memory) || seen) {
    return Option.none();
  }

  return Option.some({
    ...memory,
    attempt: heard.attempt,
    lastReportAt: Option.some(now),
    lastReportSeq: heard.seq,
  });
};

const onBotReported = (input: StepInput, envelope: BotReportEnvelope): Decision =>
  Option.match(heardFrom(envelope, input.memory, input.observed.now), {
    onNone: () => keep(input.memory),
    onSome: (memory) => onReport({ ...input, memory }, envelope.report),
  });

const onUnknownReport = ({ memory, observed }: StepInput, heard: Heard): Decision =>
  keep(Option.getOrElse(heardFrom(heard, memory, observed.now), () => memory));

const receiptOf = ({ message, memory }: StepInput): Receipt =>
  BotSessionMessage.match(message, {
    Wake: () => "accepted",
    Cancel: () => "accepted",
    TranscriptionFinished: () => "accepted",
    BotReported: ({ envelope }) => (isStale(envelope, memory) ? "stale_attempt" : "accepted"),
    UnknownReport: (heard) => (isStale(heard, memory) ? "stale_attempt" : "unknown_report"),
  });

const transition = (input: StepInput): Decision =>
  BotSessionMessage.match(input.message, {
    Wake: () => keep(input.memory),
    Cancel: () => cancel(input),
    TranscriptionFinished: ({ outcome }) => finishTranscription(input, outcome),
    BotReported: ({ envelope }) => onBotReported(input, envelope),
    UnknownReport: (heard) => onUnknownReport(input, heard),
  });

const isLost = (memory: DriverMemory, { botRunning, now }: Observed): boolean => {
  if (!botRunning) {
    return true;
  }

  return Option.match(memory.lastReportAt, {
    onSome: (lastReport) => reached(now, after(lastReport, botSessionTiming.lostAfterSilence)),
    onNone: () =>
      Option.match(memory.attemptStartedAt, {
        onNone: () => true,
        onSome: (startedAt) => reached(now, after(startedAt, botSessionTiming.readyWithin)),
      }),
  });
};

const restartOrGiveUp = (
  session: BotSessionRecord,
  memory: DriverMemory,
  observed: Observed,
): Decision => {
  const { now, botRunning } = observed;
  const { restarts, within } = botSessionTiming.restartBudget;
  const windowStart = DateTime.subtractDuration(now, within);
  const recent = memory.restarts.filter((restart) => DateTime.isGreaterThan(restart, windowStart));
  const killFirst = botRunning ? [killBot] : [];

  if (recent.length < restarts) {
    const next = startAttempt({ ...memory, restarts: [...recent, now] }, now);

    return moveTo(
      session.state === "recording" ? "recording" : "starting",
      "container_lost",
      next,
      { detail: Option.some(`attempt ${memory.attempt}`), attempt: next.attempt },
      [...killFirst, startBot(session, next)],
    );
  }

  return Option.isSome(session.recordingStartedAt)
    ? moveTo("processing", "restart_limit", memory, { recordingEndedAt: now }, killFirst)
    : moveTo("failed", "restart_limit", memory, { endedAt: now }, killFirst);
};

const stopAtRecordLimit = (memory: DriverMemory, observed: Observed): Decision => {
  const toProcessing = (commands: ReadonlyArray<BotCommand>) =>
    moveTo("processing", "record_limit", memory, { recordingEndedAt: observed.now }, commands);

  if (!observed.botRunning) {
    return toProcessing([]);
  }

  return Option.match(memory.stopRequestedAt, {
    onNone: () => askToLeave(memory, observed),
    onSome: (stoppedAt) =>
      reached(observed.now, after(stoppedAt, botSessionTiming.killAfterStop))
        ? toProcessing([killBot])
        : keep(memory),
  });
};

const whileJoining = (
  session: BotSessionRecord,
  memory: DriverMemory,
  observed: Observed,
): Decision => {
  if (reached(observed.now, lobbyDeadline(session, memory))) {
    return endAndLeave(
      "not_admitted",
      "lobby_timeout",
      { endedAt: observed.now },
      memory,
      observed,
    );
  }

  return isLost(memory, observed) ? restartOrGiveUp(session, memory, observed) : keep(memory);
};

const whileRecording = (
  session: BotSessionRecord,
  memory: DriverMemory,
  observed: Observed,
): Decision => {
  const { now } = observed;

  if (Option.isSome(memory.waitingSince) && reached(now, lobbyDeadline(session, memory))) {
    return endAndLeave("processing", "lobby_timeout", { recordingEndedAt: now }, memory, observed);
  }

  const atLimit = Option.exists(recordUntil(session), (limit) => reached(now, limit));

  if (atLimit || Option.isSome(memory.stopRequestedAt)) {
    return stopAtRecordLimit(memory, observed);
  }

  return isLost(memory, observed) ? restartOrGiveUp(session, memory, observed) : keep(memory);
};

const whileProcessing = (memory: DriverMemory, { now }: Observed): Decision =>
  Option.exists(memory.transcriptionRequestedAt, (requestedAt) =>
    reached(now, after(requestedAt, botSessionTiming.transcriptionTimeout)),
  )
    ? moveTo("failed", "transcription_timeout", memory, { endedAt: now })
    : keep(memory);

const onTime = ({ session, observed }: StepInput, memory: DriverMemory): Decision => {
  switch (session.state) {
    case "scheduled": {
      if (!reached(observed.now, session.scheduledFor)) {
        return keep(memory);
      }

      const started = startAttempt(memory, observed.now);

      return moveTo("starting", "bot_started", started, { attempt: started.attempt }, [
        startBot(session, started),
      ]);
    }

    case "starting":
    case "in_lobby":
      return whileJoining(session, memory, observed);
    case "recording":
      return whileRecording(session, memory, observed);
    case "processing":
      return whileProcessing(memory, observed);
    default:
      return keep(memory);
  }
};

const settled = (
  decision: Decision,
  wakeAt: Option.Option<DateTime.Utc>,
  extra: Partial<Pick<Decision, "memory" | "commands">> = {},
): Settled => ({
  change: decision.change,
  memory: extra.memory ?? decision.memory,
  commands: [...decision.commands, ...(extra.commands ?? [])],
  wakeAt,
});

const settleProcessing = (decision: Decision, { botRunning, now }: Observed): Settled => {
  const { memory } = decision;
  const soon = Option.some(after(now, botSessionTiming.wakeEvery));

  if (botRunning) {
    if (decision.commands.some(BotCommand.guards.KillBot)) {
      return settled(decision, soon);
    }

    return Option.match(memory.stopRequestedAt, {
      onNone: () =>
        settled(decision, soon, {
          memory: { ...memory, stopRequestedAt: Option.some(now) },
          commands: [stopBot],
        }),
      onSome: (stoppedAt) =>
        reached(now, after(stoppedAt, botSessionTiming.killAfterStop))
          ? settled(decision, soon, { commands: [killBot] })
          : settled(decision, soon),
    });
  }

  return Option.match(memory.transcriptionRequestedAt, {
    onNone: () =>
      settled(decision, Option.some(after(now, botSessionTiming.transcriptionTimeout)), {
        memory: { ...memory, transcriptionRequestedAt: Option.some(now) },
        commands: [requestTranscription],
      }),
    onSome: (requestedAt) =>
      settled(decision, Option.some(after(requestedAt, botSessionTiming.transcriptionTimeout))),
  });
};

const handOverCancelledRecording = (decision: Decision, now: DateTime.Utc): Settled =>
  Option.isSome(decision.memory.transcriptionRequestedAt)
    ? settled(decision, Option.none())
    : settled(decision, Option.some(after(now, botSessionTiming.wakeEvery)), {
        memory: { ...decision.memory, transcriptionRequestedAt: Option.some(now) },
        commands: [requestTranscription],
      });

const settleEnded = (
  decision: Decision,
  state: BotSessionState,
  session: BotSessionRecord,
  { botRunning, now }: Observed,
): Settled => {
  const soon = Option.some(after(now, botSessionTiming.wakeEvery));

  if (!botRunning) {
    return state === "cancelled" && Option.isSome(session.recordingStartedAt)
      ? handOverCancelledRecording(decision, now)
      : settled(decision, Option.none());
  }

  if (decision.commands.some(BotCommand.guards.KillBot)) {
    return settled(decision, soon);
  }

  const graceOver = Option.match(decision.memory.stopRequestedAt, {
    onNone: () => true,
    onSome: (stoppedAt) => reached(now, after(stoppedAt, botSessionTiming.killAfterStop)),
  });

  return graceOver ? settled(decision, soon, { commands: [killBot] }) : settled(decision, soon);
};

const settle = (decision: Decision, { session, observed }: StepInput): Settled => {
  const state = Option.match(decision.change, {
    onNone: () => session.state,
    onSome: (change) => change.state,
  });

  switch (state) {
    case "scheduled":
      return settled(decision, Option.some(session.scheduledFor));
    case "starting":
    case "in_lobby":
    case "recording":
      return settled(decision, Option.some(after(observed.now, botSessionTiming.wakeEvery)));
    case "processing":
      return settleProcessing(decision, observed);
    default:
      return settleEnded(decision, state, session, observed);
  }
};

export const step = (input: StepInput): Step => {
  const moved = transition(input);
  const decision = Option.isSome(moved.change) ? moved : onTime(input, moved.memory);

  return { ...settle(decision, input), receipt: receiptOf(input) };
};

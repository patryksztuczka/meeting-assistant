import { UserId } from "@meeting-assistant/domain/identity/user";
import {
  Attempt,
  BOT_PROTOCOL_VERSION,
  BOT_REPORT_ORIGIN,
  BotLaunch,
  BotReport,
  BotReportEnvelope,
} from "@meeting-assistant/domain/meetings/bot-protocol";
import type {
  LeaveReason,
  NotAdmittedReason,
} from "@meeting-assistant/domain/meetings/bot-protocol";
import type { BotSessionState, HistoryReason } from "@meeting-assistant/domain/meetings/meeting";
import { DateTime, Duration, Option, Schema } from "effect";

import { botSessionTiming } from "./bot-session-timing.ts";
import type { MeetingStanding } from "./calendar-plan.ts";
import type { BotSessionRecord, CalendarTarget, SessionChange } from "./meeting.store.ts";
import { calendarChangeDetail, movedDetail } from "./state-history-text.ts";

export const TranscriptionOutcome = Schema.TaggedUnion({
  Transcribed: {},
  TranscriptionFailed: {
    reason: Schema.Literals(["empty_recording", "transcription_failed"]),
    detail: Schema.String,
  },
});

export type TranscriptionOutcome = typeof TranscriptionOutcome.Type;

export const CheckOutcome = Schema.Literals(["checked", "unavailable"]);

export type CheckOutcome = typeof CheckOutcome.Type;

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
  CalendarChecked: { scheduledFor: Schema.DateTimeUtc, outcome: CheckOutcome },
});

export type BotSessionMessage = typeof BotSessionMessage.Type;

export type MailboxMessage = Extract<
  BotSessionMessage,
  { readonly _tag: "Wake" | "Cancel" | "TranscriptionFinished" }
>;

const OptionalTime = Schema.OptionFromNullOr(Schema.DateTimeUtcFromString);

export const PreJoin = Schema.Struct({
  scheduledFor: Schema.DateTimeUtcFromString,
  since: Schema.DateTimeUtcFromString,
  outcome: Schema.Literals(["pending", ...CheckOutcome.literals]),
});

export type PreJoin = typeof PreJoin.Type;

export const DriverMemory = Schema.Struct({
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  attemptStartedAt: OptionalTime,
  lastReportAt: OptionalTime,
  lastReportSeq: Schema.Int,
  restarts: Schema.Array(Schema.DateTimeUtcFromString),
  stopRequestedAt: OptionalTime,
  transcriptionRequestedAt: OptionalTime,
  waitingSince: OptionalTime,
  preJoin: Schema.OptionFromOptionalKey(PreJoin),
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
  CheckCalendar: { scheduledFor: Schema.DateTimeUtc },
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
  preJoin: Option.none(),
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

const CANCELLED_BECAUSE: Record<Exclude<MeetingStanding, "attend">, HistoryReason> = {
  cancelled: "meeting_cancelled",
  no_longer_a_meeting: "no_longer_a_meeting",
  skipped: "skipped",
  bot_policy: "bot_policy",
};

const NOT_CHECKED = "calendar not checked";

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

const notAdmittedReason = (reason: NotAdmittedReason | undefined): HistoryReason =>
  reason === "denied" ? "denied" : "lobby_timeout";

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
    NotAdmitted: ({ reason }) => {
      const why = notAdmittedReason(reason);

      if (waitingToJoin) {
        return moveTo("not_admitted", why, memory, { endedAt: now });
      }

      return rejoining
        ? moveTo("processing", why, memory, { recordingEndedAt: now })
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

const recordCheck = (
  memory: DriverMemory,
  {
    scheduledFor,
    outcome,
  }: { readonly scheduledFor: DateTime.Utc; readonly outcome: CheckOutcome },
  now: DateTime.Utc,
): DriverMemory =>
  Option.match(
    Option.filter(memory.preJoin, (preJoin) =>
      DateTime.Equivalence(preJoin.scheduledFor, scheduledFor),
    ),
    {
      onNone: () => memory,
      onSome: (preJoin) => ({
        ...memory,
        preJoin: Option.some({ ...preJoin, outcome, since: now }),
      }),
    },
  );

const receiptOf = ({ message, memory }: StepInput): Receipt =>
  BotSessionMessage.match(message, {
    Wake: () => "accepted",
    CalendarChecked: () => "accepted",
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
    CalendarChecked: (checked) => keep(recordCheck(input.memory, checked, input.observed.now)),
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

const startFirstAttempt = (
  session: BotSessionRecord,
  memory: DriverMemory,
  now: DateTime.Utc,
  detail: Option.Option<string>,
): Decision => {
  const started = startAttempt(memory, now);

  return moveTo("starting", "bot_started", started, { attempt: started.attempt, detail }, [
    startBot(session, started),
  ]);
};

const onTime = ({ session, observed }: StepInput, memory: DriverMemory): Decision => {
  switch (session.state) {
    case "scheduled":
      return reached(observed.now, session.scheduledFor)
        ? startFirstAttempt(session, memory, observed.now, Option.none())
        : keep(memory);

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

const joinTimeOf = (target: CalendarTarget): DateTime.Utc =>
  DateTime.subtractDuration(target.startsAt, botSessionTiming.joinLead);

const checkTimeOf = (target: CalendarTarget): DateTime.Utc =>
  DateTime.subtractDuration(target.startsAt, botSessionTiming.preJoinLead);

const checkFor = (memory: DriverMemory, scheduledFor: DateTime.Utc): Option.Option<PreJoin> =>
  Option.filter(memory.preJoin, (preJoin) =>
    DateTime.Equivalence(preJoin.scheduledFor, scheduledFor),
  );

const askCalendar = (session: BotSessionRecord, memory: DriverMemory, now: DateTime.Utc) => ({
  change: Option.none(),
  memory: {
    ...memory,
    preJoin: Option.some({
      scheduledFor: session.scheduledFor,
      since: now,
      outcome: "pending" as const,
    }),
  },
  commands: [BotCommand.cases.CheckCalendar.make({ scheduledFor: session.scheduledFor })],
});

const calendarUpdate = (
  session: BotSessionRecord,
  target: CalendarTarget,
): Option.Option<ChangeFields> => {
  const link = target.link !== session.link;

  const name =
    target.notetakerName !== session.notetakerName || target.chatMessage !== session.chatMessage;

  return link || name
    ? Option.some({
        link: target.link,
        notetakerName: target.notetakerName,
        chatMessage: target.chatMessage,
        detail: Option.some(calendarChangeDetail({ link, name })),
      })
    : Option.none();
};

const movedTo = (session: BotSessionRecord, target: CalendarTarget): ChangeFields => {
  const joinAt = joinTimeOf(target);

  return {
    scheduledFor: joinAt,
    detail: Option.some(
      movedDetail({
        from: DateTime.addDuration(session.scheduledFor, botSessionTiming.joinLead),
        to: target.startsAt,
        joinsAt: joinAt,
      }),
    ),
  };
};

const followCalendar = (
  { session, observed }: StepInput,
  target: CalendarTarget,
  memory: DriverMemory,
): Option.Option<Decision> => {
  const { now } = observed;
  const { standing } = target;

  switch (session.state) {
    case "scheduled": {
      if (standing !== "attend") {
        return Option.some(
          moveTo("cancelled", CANCELLED_BECAUSE[standing], memory, { endedAt: now }),
        );
      }

      if (!DateTime.Equivalence(joinTimeOf(target), session.scheduledFor)) {
        return Option.some(moveTo("scheduled", "rescheduled", memory, movedTo(session, target)));
      }

      return Option.map(calendarUpdate(session, target), (fields) =>
        moveTo("scheduled", "calendar_updated", memory, fields),
      );
    }

    case "starting":
    case "in_lobby": {
      if (standing !== "attend") {
        return Option.some(
          endAndLeave("cancelled", CANCELLED_BECAUSE[standing], { endedAt: now }, memory, observed),
        );
      }

      const waitAgain = { ...memory, waitingSince: Option.none(), stopRequestedAt: Option.none() };
      const killFirst = observed.botRunning ? [killBot] : [];
      const tooLate = after(now, botSessionTiming.moveStopsJoin);

      if (DateTime.isGreaterThan(joinTimeOf(target), tooLate)) {
        return Option.some(
          moveTo("scheduled", "rescheduled", waitAgain, movedTo(session, target), killFirst),
        );
      }

      return target.link === session.link
        ? Option.none()
        : Option.map(calendarUpdate(session, target), (fields) =>
            moveTo("scheduled", "calendar_updated", waitAgain, fields, killFirst),
          );
    }

    default:
      return Option.none();
  }
};

const beforeCalendarJoin = (
  session: BotSessionRecord,
  target: CalendarTarget,
  memory: DriverMemory,
  now: DateTime.Utc,
): Decision => {
  if (!reached(now, checkTimeOf(target))) {
    return keep(memory);
  }

  return Option.match(checkFor(memory, session.scheduledFor), {
    onNone: () => askCalendar(session, memory, now),
    onSome: ({ outcome, since }) => {
      if (reached(now, session.scheduledFor)) {
        return startFirstAttempt(
          session,
          memory,
          now,
          outcome === "checked" ? Option.none() : Option.some(NOT_CHECKED),
        );
      }

      const askAgain =
        outcome !== "checked" && reached(now, after(since, botSessionTiming.wakeEvery));

      return askAgain ? askCalendar(session, memory, now) : keep(memory);
    },
  });
};

const reconcile = (input: StepInput, memory: DriverMemory): Decision =>
  Option.match(input.session.target, {
    onNone: () => onTime(input, memory),
    onSome: (target) =>
      Option.getOrElse(followCalendar(input, target, memory), () =>
        input.session.state === "scheduled"
          ? beforeCalendarJoin(input.session, target, memory, input.observed.now)
          : onTime(input, memory),
      ),
  });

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

const calendarWake = (
  decision: Decision,
  session: BotSessionRecord,
  target: CalendarTarget,
  now: DateTime.Utc,
): DateTime.Utc => {
  const soon = after(now, botSessionTiming.wakeEvery);
  const atOrSoon = (moment: DateTime.Utc) => (reached(now, moment) ? soon : moment);

  if (Option.isSome(decision.change)) {
    return soon;
  }

  return Option.match(checkFor(decision.memory, session.scheduledFor), {
    onNone: () => atOrSoon(checkTimeOf(target)),
    onSome: ({ outcome, since }) => {
      switch (outcome) {
        case "pending":
          return soon;
        case "checked":
          return atOrSoon(session.scheduledFor);
        case "unavailable":
          return atOrSoon(
            DateTime.min(after(since, botSessionTiming.wakeEvery), session.scheduledFor),
          );
      }
    },
  });
};

const scheduledWake = (decision: Decision, { session, observed }: StepInput): DateTime.Utc =>
  Option.match(session.target, {
    onNone: () => session.scheduledFor,
    onSome: (target) => calendarWake(decision, session, target, observed.now),
  });

const settle = (decision: Decision, input: StepInput): Settled => {
  const { session, observed } = input;

  const state = Option.match(decision.change, {
    onNone: () => session.state,
    onSome: (change) => change.state,
  });

  switch (state) {
    case "scheduled":
      return settled(decision, Option.some(scheduledWake(decision, input)));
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
  const decision = Option.isSome(moved.change) ? moved : reconcile(input, moved.memory);

  return { ...settle(decision, input), receipt: receiptOf(input) };
};

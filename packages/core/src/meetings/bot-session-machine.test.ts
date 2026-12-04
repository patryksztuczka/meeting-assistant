import { assert, describe, it } from "@effect/vitest";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { BotReport } from "@meeting-assistant/domain/meetings/bot-protocol";
import type { BotLaunch } from "@meeting-assistant/domain/meetings/bot-protocol";
import { BotSessionId, MeetingId, MeetingLink } from "@meeting-assistant/domain/meetings/meeting";
import { DateTime, Duration, Option, Schema } from "effect";

import { ICalUId } from "../calendar/index.ts";
import { defaultOrganizationPolicy, leaveRulesOf } from "../organization/index.ts";
import {
  BotCommand,
  BotSessionMessage,
  TranscriptionOutcome,
  memoryFor,
  step,
} from "./bot-session-machine.ts";
import type { DriverMemory, PreJoin, Step } from "./bot-session-machine.ts";
import type { BotSessionRecord, CalendarTarget } from "./meeting.store.ts";

const botSessionId = BotSessionId.make("8a5f1c9e-3b2d-4e7f-9a1b-2c3d4e5f6a7b");

const at = (time: string) =>
  DateTime.makeUnsafe(`2026-12-04T${time.length === 5 ? `${time}:00` : time}.000Z`);

const iso = (time: DateTime.Utc) => DateTime.formatIso(time);

const session = (overrides: Partial<BotSessionRecord> = {}): BotSessionRecord => ({
  id: botSessionId,
  meetingId: MeetingId.make("1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f"),
  state: "scheduled",
  version: 3,
  attempt: 0,
  link: MeetingLink.make("https://meet.google.com/abc-defg-hij"),
  notetakerName: "Ana Smith Notetaker",
  chatMessage: "Recording a transcript for Ana Smith",
  rules: {
    lobbyTimeout: Duration.minutes(30),
    leaveRules: leaveRulesOf(defaultOrganizationPolicy),
  },
  meetingEndsAt: Option.none(),
  target: Option.none(),
  scheduledFor: at("10:00"),
  recordingStartedAt: Option.none(),
  recordingEndedAt: Option.none(),
  endedAt: Option.none(),
  createdAt: at("09:59"),
  ...overrides,
});

const recordingSince = (time: string, overrides: Partial<BotSessionRecord> = {}) =>
  session({ state: "recording", recordingStartedAt: Option.some(at(time)), ...overrides });

const memory = (overrides: Partial<DriverMemory> = {}): DriverMemory => ({
  attempt: 1,
  attemptStartedAt: Option.some(at("10:00")),
  lastReportAt: Option.some(at("10:00")),
  lastReportSeq: 0,
  restarts: [],
  stopRequestedAt: Option.none(),
  transcriptionRequestedAt: Option.none(),
  waitingSince: Option.none(),
  preJoin: Option.none(),
  ...overrides,
});

const wake = BotSessionMessage.cases.Wake.make({});

const cancel = BotSessionMessage.cases.Cancel.make({ by: UserId.make("user-ana") });

const reported = (attempt: number, seq: number, report: BotReport) =>
  BotSessionMessage.cases.BotReported.make({
    envelope: { protocol: 1, attempt, seq, at: at("10:00"), report },
  });

const transcribed = BotSessionMessage.cases.TranscriptionFinished.make({
  outcome: TranscriptionOutcome.cases.Transcribed.make({}),
});

interface Run {
  readonly session?: BotSessionRecord;
  readonly memory?: DriverMemory;
  readonly botRunning?: boolean;
  readonly now: string;
  readonly message?: BotSessionMessage;
}

const run = (input: Run): Step =>
  step({
    session: input.session ?? session(),
    memory: input.memory ?? memory(),
    observed: { botRunning: input.botRunning ?? true, now: at(input.now) },
    message: input.message ?? wake,
  });

const outcome = (result: Step) => ({
  state: Option.getOrNull(Option.map(result.change, (change) => change.state)),
  reason: Option.getOrNull(Option.map(result.change, (change) => change.reason)),
  commands: result.commands.map((command) => command._tag),
});

const launchOf = (result: Step): BotLaunch => {
  const command = result.commands.find(BotCommand.guards.StartBot);

  assert.isDefined(command);

  return command.launch;
};

describe("memoryFor", () => {
  it("rebuilds memory from the attempt in Postgres when none is kept", () => {
    const rebuilt = memoryFor(
      Option.none(),
      session({ state: "recording", attempt: 4 }),
      at("10:30"),
    );

    assert.strictEqual(rebuilt.attempt, 4);
    assert.strictEqual(iso(Option.getOrThrow(rebuilt.attemptStartedAt)), iso(at("10:30")));
    assert.isTrue(Option.isNone(rebuilt.lastReportAt));
    assert.strictEqual(rebuilt.lastReportSeq, -1);
    assert.deepStrictEqual(rebuilt.restarts, []);
  });

  it("keeps memory that is at the attempt in Postgres", () => {
    const kept = memory({ attempt: 4, lastReportSeq: 9 });

    assert.strictEqual(memoryFor(Option.some(kept), session({ attempt: 4 }), at("10:30")), kept);
  });

  it("rebuilds memory that is behind the attempt in Postgres", () => {
    const rebuilt = memoryFor(
      Option.some(memory({ attempt: 3, lastReportSeq: 9 })),
      session({ attempt: 4 }),
      at("10:30"),
    );

    assert.strictEqual(rebuilt.attempt, 4);
    assert.strictEqual(rebuilt.lastReportSeq, -1);
  });

  it("restarts a lost Bot after rebuilt memory with an attempt it never used", () => {
    const now = "10:30";
    const recording = recordingSince("10:05", { attempt: 4 });

    const result = run({
      now,
      botRunning: false,
      session: recording,
      memory: memoryFor(Option.none(), recording, at(now)),
    });

    assert.strictEqual(launchOf(result).attempt, 5);
  });

  it("gives a running Bot time to report after rebuilt memory", () => {
    const recording = recordingSince("10:05", { attempt: 4 });
    const rebuilt = memoryFor(Option.none(), recording, at("10:30"));

    assert.deepStrictEqual(
      outcome(run({ now: "10:31:59", session: recording, memory: rebuilt })).commands,
      [],
    );
    assert.deepStrictEqual(
      outcome(run({ now: "10:32", session: recording, memory: rebuilt })).commands,
      ["KillBot", "StartBot"],
    );
  });
});

describe("step: scheduled", () => {
  it("waits for the scheduled time", () => {
    const result = run({ now: "09:58", botRunning: false, message: wake });

    assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: [] });
    assert.strictEqual(iso(Option.getOrThrow(result.wakeAt)), iso(at("10:00")));
  });

  it("starts the first attempt at the scheduled time", () => {
    const result = run({
      now: "10:00",
      botRunning: false,
      message: wake,
      memory: memory({ attempt: 0, lastReportAt: Option.none(), lastReportSeq: -1 }),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "starting",
      reason: "bot_started",
      commands: ["StartBot"],
    });
    assert.strictEqual(launchOf(result).attempt, 1);
    assert.strictEqual(result.memory.attempt, 1);
    assert.strictEqual(Option.getOrThrow(result.change).attempt, 1);
    assert.strictEqual(iso(Option.getOrThrow(result.wakeAt)), iso(at("10:00:15")));
  });

  it("gives the Bot everything it needs to join", () => {
    const launch = launchOf(
      run({ now: "10:00", botRunning: false, memory: memory({ attempt: 0 }) }),
    );

    assert.deepStrictEqual(
      {
        ...launch,
        lobbyDeadline: iso(launch.lobbyDeadline),
        recordUntil: iso(launch.recordUntil),
      },
      {
        protocol: 1,
        botSessionId,
        attempt: 1,
        meetingLink: MeetingLink.make("https://meet.google.com/abc-defg-hij"),
        notetakerName: "Ana Smith Notetaker",
        chatMessage: "Recording a transcript for Ana Smith",
        lobbyDeadline: "2026-12-04T10:30:00.000Z",
        aloneLimitSeconds: 120,
        recordUntil: "2026-12-04T14:30:00.000Z",
        chunkSeconds: 30,
        reportOrigin: "http://bot-session.internal",
      },
    );
  });

  it("ends the lobby wait of a calendar Meeting when the meeting ends", () => {
    const launch = launchOf(
      run({
        now: "10:00",
        botRunning: false,
        memory: memory({ attempt: 0 }),
        session: session({ meetingEndsAt: Option.some(at("10:20")) }),
      }),
    );

    assert.strictEqual(iso(launch.lobbyDeadline), iso(at("10:20")));
  });
});

describe("step: a Bot that should be running", () => {
  it("leaves a healthy Bot alone and wakes again in 15 s", () => {
    const result = run({
      now: "10:20",
      session: recordingSince("10:05"),
      memory: memory({ lastReportAt: Option.some(at("10:19:50")) }),
    });

    assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: [] });
    assert.strictEqual(iso(Option.getOrThrow(result.wakeAt)), iso(at("10:20:15")));
  });

  it("starts the next attempt when the container stopped", () => {
    const result = run({
      now: "10:21",
      botRunning: false,
      session: recordingSince("10:00"),
      memory: memory({ lastReportAt: Option.some(at("10:20")) }),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "recording",
      reason: "container_lost",
      commands: ["StartBot"],
    });
    assert.strictEqual(launchOf(result).attempt, 2);
    assert.strictEqual(Option.getOrThrow(result.change).attempt, 2);
  });

  it("kills a silent Bot after 45 s and starts the next attempt", () => {
    const quiet = {
      session: recordingSince("10:00"),
      memory: memory({ lastReportAt: Option.some(at("10:20")) }),
    };

    assert.deepStrictEqual(outcome(run({ ...quiet, now: "10:20:44" })).commands, []);
    assert.deepStrictEqual(outcome(run({ ...quiet, now: "10:20:45" })), {
      state: "recording",
      reason: "container_lost",
      commands: ["KillBot", "StartBot"],
    });
  });

  it("counts a Bot that has not reported within 2 min of its start as lost", () => {
    const starting = {
      session: session({ state: "starting" }),
      memory: memory({ lastReportAt: Option.none(), lastReportSeq: -1 }),
    };

    assert.deepStrictEqual(outcome(run({ ...starting, now: "10:01:59" })).commands, []);
    assert.deepStrictEqual(outcome(run({ ...starting, now: "10:02" })), {
      state: "starting",
      reason: "container_lost",
      commands: ["KillBot", "StartBot"],
    });
  });

  it("starts over from starting when the Bot is lost in the lobby", () => {
    const result = run({
      now: "10:10",
      botRunning: false,
      session: session({ state: "in_lobby" }),
      memory: memory({ waitingSince: Option.some(at("10:00")) }),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "starting",
      reason: "container_lost",
      commands: ["StartBot"],
    });
    assert.strictEqual(iso(launchOf(result).lobbyDeadline), iso(at("10:30")));
  });

  it("ends an Ad-hoc Meeting's lobby wait after the Lobby timeout", () => {
    const waiting = {
      session: session({ state: "in_lobby" }),
      memory: memory({
        waitingSince: Option.some(at("10:00")),
        lastReportAt: Option.some(at("10:29:50")),
      }),
    };

    assert.deepStrictEqual(outcome(run({ ...waiting, now: "10:29:59" })).commands, []);
    assert.deepStrictEqual(outcome(run({ ...waiting, now: "10:30" })), {
      state: "not_admitted",
      reason: "lobby_timeout",
      commands: ["StopBot"],
    });
  });

  it("ends a calendar Meeting's lobby wait when the meeting ends", () => {
    const result = run({
      now: "10:20",
      session: session({ state: "in_lobby", meetingEndsAt: Option.some(at("10:20")) }),
      memory: memory({
        waitingSince: Option.some(at("10:00")),
        lastReportAt: Option.some(at("10:19:50")),
      }),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "not_admitted",
      reason: "lobby_timeout",
      commands: ["StopBot"],
    });
  });

  it("asks the Bot to leave at the record limit and keeps recording until it does", () => {
    const result = run({
      now: "14:05",
      session: recordingSince("10:05"),
      memory: memory({ lastReportAt: Option.some(at("14:04:55")) }),
    });

    assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: ["StopBot"] });
    assert.strictEqual(iso(Option.getOrThrow(result.memory.stopRequestedAt)), iso(at("14:05")));
  });

  it("kills a Bot still running 60 s after it was asked to leave", () => {
    const stopping = {
      session: recordingSince("10:05"),
      memory: memory({
        lastReportAt: Option.some(at("14:05:20")),
        stopRequestedAt: Option.some(at("14:05")),
      }),
    };

    assert.deepStrictEqual(outcome(run({ ...stopping, now: "14:05:59" })).commands, []);
    assert.deepStrictEqual(outcome(run({ ...stopping, now: "14:06" })), {
      state: "processing",
      reason: "record_limit",
      commands: ["KillBot"],
    });
  });

  it("moves to processing once a Bot asked to leave has exited, without restarting it", () => {
    const result = run({
      now: "14:05:30",
      botRunning: false,
      session: recordingSince("10:05"),
      memory: memory({ stopRequestedAt: Option.some(at("14:05")) }),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "processing",
      reason: "record_limit",
      commands: ["RequestTranscription"],
    });
  });
});

describe("step: rejoins during recording", () => {
  const lost = run({
    now: "10:21",
    botRunning: false,
    session: recordingSince("10:00"),
    memory: memory({ lastReportAt: Option.some(at("10:20")) }),
  });

  it("keeps the session recording and waits for the new Bot to be let in", () => {
    assert.strictEqual(Option.getOrThrow(lost.change).state, "recording");
    assert.strictEqual(iso(Option.getOrThrow(lost.memory.waitingSince)), iso(at("10:21")));
    assert.strictEqual(iso(launchOf(lost).lobbyDeadline), iso(at("10:51")));
    assert.strictEqual(iso(launchOf(lost).recordUntil), iso(at("14:00")));
  });

  it("records the rejoin once the new Bot is let in", () => {
    const result = run({
      now: "10:23",
      session: recordingSince("10:00"),
      memory: lost.memory,
      message: reported(2, 3, BotReport.cases.Admitted.make({ recordingStartedAt: at("10:23") })),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "recording",
      reason: "rejoined",
      commands: [],
    });
    assert.isTrue(Option.isNone(result.memory.waitingSince));
  });

  it("does not record the lobby of a rejoin as a state change", () => {
    const result = run({
      now: "10:22",
      session: recordingSince("10:00"),
      memory: lost.memory,
      message: reported(2, 2, BotReport.cases.InLobby.make({})),
    });

    assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: [] });
  });

  it("moves to processing when nobody lets the new Bot back in", () => {
    const result = run({
      now: "10:51",
      session: recordingSince("10:00"),
      memory: { ...lost.memory, lastReportAt: Option.some(at("10:50:55")) },
    });

    assert.deepStrictEqual(outcome(result), {
      state: "processing",
      reason: "lobby_timeout",
      commands: ["StopBot"],
    });
  });
});

describe("step: the restart budget", () => {
  const spent = [at("10:01"), at("10:05"), at("10:10")];

  it("moves a session with audio to processing when the budget is spent", () => {
    const result = run({
      now: "10:12",
      botRunning: false,
      session: recordingSince("10:00"),
      memory: memory({ attempt: 4, restarts: spent }),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "processing",
      reason: "restart_limit",
      commands: ["RequestTranscription"],
    });
  });

  it("ends a session without audio failed when the budget is spent", () => {
    const result = run({
      now: "10:12",
      session: session({ state: "starting" }),
      memory: memory({ attempt: 4, restarts: spent, lastReportAt: Option.some(at("10:11")) }),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "failed",
      reason: "restart_limit",
      commands: ["KillBot"],
    });
  });

  it("forgets restarts older than 15 min", () => {
    const result = run({
      now: "10:16",
      botRunning: false,
      session: recordingSince("10:00"),
      memory: memory({ attempt: 4, restarts: spent }),
    });

    assert.deepStrictEqual(outcome(result).reason, "container_lost");
    assert.deepStrictEqual(result.memory.restarts.map(iso), [
      iso(at("10:05")),
      iso(at("10:10")),
      iso(at("10:16")),
    ]);
  });
});

describe("step: reports", () => {
  const report = (state: BotSessionRecord["state"], payload: BotReport, extra: Partial<Run> = {}) =>
    outcome(
      run({
        now: "10:03",
        session: session({ state }),
        memory: memory({ waitingSince: Option.some(at("10:00")) }),
        message: reported(1, 1, payload),
        ...extra,
      }),
    );

  it("moves a starting session to in_lobby", () => {
    assert.deepStrictEqual(report("starting", BotReport.cases.InLobby.make({})), {
      state: "in_lobby",
      reason: "lobby_reached",
      commands: [],
    });
  });

  it("moves to recording when the Bot is let in, from the lobby or straight from starting", () => {
    const admitted = BotReport.cases.Admitted.make({ recordingStartedAt: at("10:02:30") });

    for (const state of ["starting", "in_lobby"] as const) {
      const result = run({
        now: "10:03",
        session: session({ state }),
        memory: memory({ waitingSince: Option.some(at("10:00")) }),
        message: reported(1, 1, admitted),
      });

      assert.deepStrictEqual(outcome(result), {
        state: "recording",
        reason: "admitted",
        commands: [],
      });
      assert.strictEqual(
        iso(Option.getOrThrow(result.change).recordingStartedAt ?? at("00:00")),
        iso(at("10:02:30")),
      );
    }
  });

  it("moves to processing when the Bot leaves, with the reason it gave", () => {
    const left = (reason: "alone" | "meeting_ended" | "record_until" | "removed") =>
      report("recording", BotReport.cases.Left.make({ reason }), {
        session: recordingSince("10:00"),
      });

    assert.deepStrictEqual(left("alone"), {
      state: "processing",
      reason: "left_alone",
      commands: ["StopBot"],
    });
    assert.strictEqual(left("meeting_ended").reason, "meeting_ended");
    assert.strictEqual(left("record_until").reason, "record_limit");
    assert.strictEqual(left("removed").reason, "stop_requested");
  });

  it("names the record limit when a Bot asked to leave at the limit reports it left", () => {
    const result = run({
      now: "14:05:10",
      session: recordingSince("10:05"),
      memory: memory({ stopRequestedAt: Option.some(at("14:05")) }),
      message: reported(1, 1, BotReport.cases.Left.make({ reason: "stop_signal" })),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "processing",
      reason: "record_limit",
      commands: [],
    });
  });

  it("ends not_admitted when the Bot reports nobody let it in", () => {
    assert.deepStrictEqual(report("in_lobby", BotReport.cases.NotAdmitted.make({})), {
      state: "not_admitted",
      reason: "lobby_timeout",
      commands: ["KillBot"],
    });
  });

  it("ends not_admitted as denied when someone in the meeting refused the Bot", () => {
    assert.deepStrictEqual(
      report("in_lobby", BotReport.cases.NotAdmitted.make({ reason: "denied" })),
      { state: "not_admitted", reason: "denied", commands: ["KillBot"] },
    );
  });

  it("names the Lobby timeout when the Platform stopped asking for the Bot", () => {
    assert.strictEqual(
      report("in_lobby", BotReport.cases.NotAdmitted.make({ reason: "no_one_responded" })).reason,
      "lobby_timeout",
    );
  });

  it("ends failed with the Bot's message when it could not join", () => {
    const result = run({
      now: "10:03",
      botRunning: false,
      session: session({ state: "starting" }),
      message: reported(
        1,
        1,
        BotReport.cases.Failed.make({ reason: "sign_in", message: "the link asks for a sign-in" }),
      ),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "failed",
      reason: "join_failed",
      commands: [],
    });
    assert.deepStrictEqual(
      Option.getOrThrow(result.change).detail,
      Option.some("the link asks for a sign-in"),
    );
  });

  it("moves to processing when the Bot fails after it recorded audio", () => {
    const result = report(
      "recording",
      BotReport.cases.Failed.make({ reason: "page_crashed", message: "the page crashed" }),
      { session: recordingSince("10:00"), botRunning: false },
    );

    assert.deepStrictEqual(result, {
      state: "processing",
      reason: "join_failed",
      commands: ["RequestTranscription"],
    });
  });

  it("notes the time and sequence of a heartbeat without changing the session", () => {
    const result = run({
      now: "10:20",
      session: recordingSince("10:00"),
      memory: memory({ lastReportSeq: 6, lastReportAt: Option.some(at("10:19:50")) }),
      message: reported(
        1,
        7,
        BotReport.cases.Heartbeat.make({ participants: 3, lastChunkSeq: 38 }),
      ),
    });

    assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: [] });
    assert.strictEqual(result.memory.lastReportSeq, 7);
    assert.strictEqual(iso(Option.getOrThrow(result.memory.lastReportAt)), iso(at("10:20")));
  });

  it("ignores a report from an earlier attempt", () => {
    const before = memory({
      attempt: 2,
      lastReportSeq: 0,
      lastReportAt: Option.some(at("10:02:50")),
    });

    const result = run({
      now: "10:03",
      session: session({ state: "in_lobby" }),
      memory: before,
      message: reported(1, 9, BotReport.cases.Admitted.make({ recordingStartedAt: at("10:03") })),
    });

    assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: [] });
    assert.deepStrictEqual(result.memory, before);
    assert.strictEqual(result.receipt, "stale_attempt");
  });

  it("ignores a report it has already seen, so the Bot can retry any report", () => {
    const before = memory({ lastReportSeq: 4, lastReportAt: Option.some(at("10:02:50")) });

    const result = run({
      now: "10:03",
      session: session({ state: "starting" }),
      memory: before,
      message: reported(1, 4, BotReport.cases.InLobby.make({})),
    });

    assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: [] });
    assert.deepStrictEqual(result.memory, before);
    assert.strictEqual(result.receipt, "accepted");
  });

  it("accepts a report it acts on", () => {
    const result = run({
      now: "10:03",
      session: session({ state: "starting" }),
      message: reported(1, 1, BotReport.cases.InLobby.make({})),
    });

    assert.strictEqual(result.receipt, "accepted");
  });

  it("takes a report of a kind it does not know as a sign of life and nothing more", () => {
    const result = run({
      now: "10:03",
      session: session({ state: "starting" }),
      memory: memory({ lastReportSeq: 4, lastReportAt: Option.some(at("10:02:00")) }),
      message: BotSessionMessage.cases.UnknownReport.make({ attempt: 1, seq: 5, tag: "Muted" }),
    });

    assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: [] });
    assert.strictEqual(result.receipt, "unknown_report");
    assert.strictEqual(result.memory.lastReportSeq, 5);
    assert.strictEqual(iso(Option.getOrThrow(result.memory.lastReportAt)), iso(at("10:03")));
  });

  it("answers stale to a report of an unknown kind from an earlier attempt", () => {
    const before = memory({ attempt: 2, lastReportAt: Option.some(at("10:02:55")) });

    const result = run({
      now: "10:03",
      session: session({ state: "starting" }),
      memory: before,
      message: BotSessionMessage.cases.UnknownReport.make({ attempt: 1, seq: 5, tag: "Muted" }),
    });

    assert.strictEqual(result.receipt, "stale_attempt");
    assert.deepStrictEqual(result.memory, before);
  });

  it("follows a Bot from a later attempt than it remembers", () => {
    const result = run({
      now: "10:20",
      session: recordingSince("10:00"),
      memory: memory({ attempt: 0, lastReportSeq: -1 }),
      message: reported(
        3,
        12,
        BotReport.cases.Heartbeat.make({ participants: 2, lastChunkSeq: 30 }),
      ),
    });

    assert.strictEqual(result.memory.attempt, 3);
    assert.strictEqual(result.memory.lastReportSeq, 12);
  });
});

describe("step: cancel", () => {
  it("cancels a scheduled session without a Bot to stop", () => {
    assert.deepStrictEqual(outcome(run({ now: "09:50", botRunning: false, message: cancel })), {
      state: "cancelled",
      reason: "cancelled_by_owner",
      commands: [],
    });
  });

  it("cancels a running session and asks its Bot to leave", () => {
    for (const state of ["starting", "in_lobby", "recording"] as const) {
      const result = run({
        now: "10:10",
        session: session({ state, recordingStartedAt: Option.some(at("10:05")) }),
        memory: memory({ lastReportAt: Option.some(at("10:09:55")) }),
        message: cancel,
      });

      assert.deepStrictEqual(outcome(result), {
        state: "cancelled",
        reason: "cancelled_by_owner",
        commands: ["StopBot"],
      });
    }
  });

  it("refuses to cancel once recording has ended", () => {
    const result = run({
      now: "11:00",
      botRunning: false,
      session: session({ state: "processing" }),
      memory: memory({ transcriptionRequestedAt: Option.some(at("10:50")) }),
      message: cancel,
    });

    assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: [] });
  });

  it("hands nothing over for a cancelled session that never recorded", () => {
    const result = run({
      now: "10:12",
      botRunning: false,
      session: session({ state: "cancelled" }),
      memory: memory({ stopRequestedAt: Option.some(at("10:10")) }),
    });

    assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: [] });
    assert.isTrue(Option.isNone(result.wakeAt));
  });

  it("hands a cancelled Recording over to be discarded once its Bot has exited", () => {
    const cancelled = {
      session: session({ state: "cancelled", recordingStartedAt: Option.some(at("10:05")) }),
      memory: memory({ stopRequestedAt: Option.some(at("10:10")) }),
    };

    assert.deepStrictEqual(outcome(run({ ...cancelled, now: "10:10:30" })).commands, []);

    const handedOver = run({ ...cancelled, now: "10:10:45", botRunning: false });

    assert.deepStrictEqual(outcome(handedOver).commands, ["RequestTranscription"]);
    assert.strictEqual(iso(Option.getOrThrow(handedOver.wakeAt)), iso(at("10:11")));

    const afterwards = run({
      ...cancelled,
      memory: handedOver.memory,
      now: "10:11",
      botRunning: false,
    });

    assert.deepStrictEqual(outcome(afterwards).commands, []);
    assert.isTrue(Option.isNone(afterwards.wakeAt));
  });

  it("hands the Recording over at once when its Bot is already gone at cancel", () => {
    const result = run({
      now: "10:10",
      botRunning: false,
      session: recordingSince("10:05"),
      message: cancel,
    });

    assert.deepStrictEqual(outcome(result), {
      state: "cancelled",
      reason: "cancelled_by_owner",
      commands: ["RequestTranscription"],
    });
  });
});

describe("step: processing", () => {
  it("asks for the Transcript once the Bot has exited", () => {
    const result = run({
      now: "11:00",
      botRunning: false,
      session: session({ state: "processing" }),
    });

    assert.deepStrictEqual(outcome(result).commands, ["RequestTranscription"]);
    assert.strictEqual(iso(Option.getOrThrow(result.wakeAt)), iso(at("13:00")));
  });

  it("asks for the Transcript only once", () => {
    const result = run({
      now: "11:01",
      botRunning: false,
      session: session({ state: "processing" }),
      memory: memory({ transcriptionRequestedAt: Option.some(at("11:00")) }),
    });

    assert.deepStrictEqual(outcome(result).commands, []);
  });

  it("waits for the Bot to exit, then kills it 60 s after asking it to leave", () => {
    const processing = { session: session({ state: "processing" }) };
    const asked = run({ ...processing, now: "11:00" });

    assert.deepStrictEqual(outcome(asked).commands, ["StopBot"]);
    assert.deepStrictEqual(
      outcome(run({ ...processing, memory: asked.memory, now: "11:00:59" })).commands,
      [],
    );
    assert.deepStrictEqual(
      outcome(run({ ...processing, memory: asked.memory, now: "11:01" })).commands,
      ["KillBot"],
    );
  });

  it("ends done when the Transcript is made", () => {
    const result = run({
      now: "11:10",
      botRunning: false,
      session: session({ state: "processing" }),
      memory: memory({ transcriptionRequestedAt: Option.some(at("11:00")) }),
      message: transcribed,
    });

    assert.deepStrictEqual(outcome(result), { state: "done", reason: "transcribed", commands: [] });
    assert.isTrue(Option.isNone(result.wakeAt));
  });

  it("ends failed with the reason transcription gave", () => {
    const result = run({
      now: "11:10",
      botRunning: false,
      session: session({ state: "processing" }),
      memory: memory({ transcriptionRequestedAt: Option.some(at("11:00")) }),
      message: BotSessionMessage.cases.TranscriptionFinished.make({
        outcome: TranscriptionOutcome.cases.TranscriptionFailed.make({
          reason: "empty_recording",
          detail: "no chunks",
        }),
      }),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "failed",
      reason: "empty_recording",
      commands: [],
    });
  });

  it("ends failed when no outcome arrives within 2 h", () => {
    const waiting = {
      botRunning: false,
      session: session({ state: "processing" }),
      memory: memory({ transcriptionRequestedAt: Option.some(at("11:00")) }),
    };

    assert.strictEqual(outcome(run({ ...waiting, now: "12:59:59" })).state, null);
    assert.deepStrictEqual(outcome(run({ ...waiting, now: "13:00" })), {
      state: "failed",
      reason: "transcription_timeout",
      commands: [],
    });
  });
});

describe("step: ended sessions", () => {
  it("kills a leftover Bot", () => {
    assert.deepStrictEqual(
      outcome(run({ now: "12:00", session: session({ state: "done" }) })).commands,
      ["KillBot"],
    );
  });

  it("gives a Bot asked to leave 60 s before killing it", () => {
    const cancelled = {
      session: session({ state: "cancelled" }),
      memory: memory({ stopRequestedAt: Option.some(at("10:10")) }),
    };

    assert.deepStrictEqual(outcome(run({ ...cancelled, now: "10:10:59" })).commands, []);
    assert.deepStrictEqual(outcome(run({ ...cancelled, now: "10:11" })).commands, ["KillBot"]);
  });

  it("stops waking once nothing runs", () => {
    const result = run({ now: "12:00", botRunning: false, session: session({ state: "done" }) });

    assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: [] });
    assert.isTrue(Option.isNone(result.wakeAt));
  });

  it.prop(
    "never moves an ended session",
    [
      BotSessionMessage,
      Schema.Literals(["done", "not_admitted", "failed", "cancelled"]),
      Schema.Boolean,
    ],
    ([message, state, botRunning]) =>
      Option.isNone(
        step({
          session: session({ state }),
          memory: memory(),
          observed: { botRunning, now: at("12:00") },
          message,
        }).change,
      ),
  );
});

const teamsLink = MeetingLink.make("https://teams.microsoft.com/meet/4387520962?p=Xc9Rk2");

const target = (startsAt: string, overrides: Partial<CalendarTarget> = {}): CalendarTarget => ({
  iCalUId: ICalUId.make("040000008200E00074C5B7101A82E00800000000F0C9F3"),
  startsAt: at(startsAt),
  link: MeetingLink.make("https://meet.google.com/abc-defg-hij"),
  notetakerName: "Ana Smith Notetaker",
  chatMessage: "Recording a transcript for Ana Smith",
  standing: "attend",
  ...overrides,
});

const calendarSession = (
  scheduledFor: string,
  calendar: CalendarTarget,
  overrides: Partial<BotSessionRecord> = {},
) => session({ scheduledFor: at(scheduledFor), target: Option.some(calendar), ...overrides });

const checked = (
  scheduledFor: string,
  outcome: PreJoin["outcome"],
  since = "09:58",
): Option.Option<PreJoin> =>
  Option.some({ scheduledFor: at(scheduledFor), since: at(since), outcome });

const notStarted = memory({
  attempt: 0,
  attemptStartedAt: Option.none(),
  lastReportAt: Option.none(),
  lastReportSeq: -1,
});

const calendarChecked = (scheduledFor: string, outcome: "checked" | "unavailable") =>
  BotSessionMessage.cases.CalendarChecked.make({ scheduledFor: at(scheduledFor), outcome });

const changeOf = (result: Step) => Option.getOrThrow(result.change);

const wakesAt = (result: Step) => iso(Option.getOrThrow(result.wakeAt));

describe("step: a calendar Meeting before its Bot joins", () => {
  const cancellations = [
    { standing: "cancelled", reason: "meeting_cancelled" },
    { standing: "no_longer_a_meeting", reason: "no_longer_a_meeting" },
    { standing: "skipped", reason: "skipped" },
    { standing: "bot_policy", reason: "bot_policy" },
  ] as const;

  for (const { standing, reason } of cancellations) {
    it(`cancels a scheduled Bot Session when the Meeting's standing is ${standing}`, () => {
      const result = run({
        now: "09:42",
        botRunning: false,
        memory: notStarted,
        session: calendarSession("09:59", target("10:00", { standing })),
      });

      assert.deepStrictEqual(outcome(result), { state: "cancelled", reason, commands: [] });
      assert.strictEqual(
        iso(Option.getOrThrow(Option.fromUndefinedOr(changeOf(result).endedAt))),
        iso(at("09:42")),
      );
      assert.isTrue(Option.isNone(result.wakeAt));
    });
  }

  const moves = [
    {
      label: "60 minutes later",
      startsAt: "11:00",
      joinsAt: "10:59",
      detail: "10:00 to 11:00; the Notetaker joins at 10:59",
    },
    {
      label: "30 minutes later",
      startsAt: "10:30",
      joinsAt: "10:29",
      detail: "10:00 to 10:30; the Notetaker joins at 10:29",
    },
    {
      label: "30 minutes earlier",
      startsAt: "09:30",
      joinsAt: "09:29",
      detail: "10:00 to 09:30; the Notetaker joins at 09:29",
    },
  ] as const;

  for (const { label, startsAt, joinsAt, detail } of moves) {
    it(`reschedules a Bot Session whose Meeting moved ${label}`, () => {
      const result = run({
        now: "09:20",
        botRunning: false,
        memory: notStarted,
        session: calendarSession("09:59", target(startsAt)),
      });

      assert.deepStrictEqual(outcome(result), {
        state: "scheduled",
        reason: "rescheduled",
        commands: [],
      });
      assert.strictEqual(
        iso(Option.getOrThrow(Option.fromUndefinedOr(changeOf(result).scheduledFor))),
        iso(at(joinsAt)),
      );
      assert.strictEqual(Option.getOrThrow(changeOf(result).detail), detail);
    });
  }

  it("names the new day when a Meeting moves to another day", () => {
    const result = run({
      now: "09:20",
      botRunning: false,
      memory: notStarted,
      session: calendarSession("09:59", {
        ...target("10:00"),
        startsAt: DateTime.makeUnsafe("2026-12-05T09:00:00.000Z"),
      }),
    });

    assert.strictEqual(
      Option.getOrThrow(changeOf(result).detail),
      "10:00 to 2026-12-05 09:00; the Notetaker joins at 08:59",
    );
  });

  it("takes the new Meeting Link before it joins", () => {
    const result = run({
      now: "09:42",
      botRunning: false,
      memory: notStarted,
      session: calendarSession("09:59", target("10:00", { link: teamsLink })),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "scheduled",
      reason: "calendar_updated",
      commands: [],
    });
    assert.strictEqual(changeOf(result).link, teamsLink);
    assert.strictEqual(Option.getOrThrow(changeOf(result).detail), "the Meeting Link");
  });

  it("takes the new Owner's name before it joins", () => {
    const result = run({
      now: "09:42",
      botRunning: false,
      memory: notStarted,
      session: calendarSession(
        "09:59",
        target("10:00", {
          notetakerName: "Ben Ito Notetaker",
          chatMessage: "Recording a transcript for Ben Ito",
        }),
      ),
    });

    assert.strictEqual(outcome(result).reason, "calendar_updated");
    assert.strictEqual(changeOf(result).notetakerName, "Ben Ito Notetaker");
    assert.strictEqual(changeOf(result).chatMessage, "Recording a transcript for Ben Ito");
    assert.strictEqual(Option.getOrThrow(changeOf(result).detail), "the Notetaker's name");
  });

  it("takes one calendar difference per step and wakes 15 s later for the next", () => {
    const result = run({
      now: "09:20",
      botRunning: false,
      memory: notStarted,
      session: calendarSession("09:59", target("11:00", { link: teamsLink })),
    });

    assert.strictEqual(outcome(result).reason, "rescheduled");
    assert.isUndefined(changeOf(result).link);
    assert.strictEqual(wakesAt(result), iso(at("09:20:15")));
  });

  it("waits for the Pre-join check 2 minutes before the start", () => {
    const result = run({
      now: "09:42",
      botRunning: false,
      memory: notStarted,
      session: calendarSession("09:59", target("10:00")),
    });

    assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: [] });
    assert.strictEqual(wakesAt(result), iso(at("09:58")));
  });

  it("asks for the Pre-join check 2 minutes before the start", () => {
    const result = run({
      now: "09:58",
      botRunning: false,
      memory: notStarted,
      session: calendarSession("09:59", target("10:00")),
    });

    assert.deepStrictEqual(outcome(result), {
      state: null,
      reason: null,
      commands: ["CheckCalendar"],
    });
    assert.deepStrictEqual(
      result.commands
        .filter(BotCommand.guards.CheckCalendar)
        .map((command) => iso(command.scheduledFor)),
      [iso(at("09:59"))],
    );
    assert.deepStrictEqual(result.memory.preJoin, checked("09:59", "pending"));
    assert.strictEqual(wakesAt(result), iso(at("09:58:15")));
  });

  it("asks for the Pre-join check once per scheduled time", () => {
    const result = run({
      now: "09:58:30",
      botRunning: false,
      memory: memory({ ...notStarted, preJoin: checked("09:59", "checked") }),
      session: calendarSession("09:59", target("10:00")),
    });

    assert.deepStrictEqual(outcome(result).commands, []);
    assert.strictEqual(wakesAt(result), iso(at("09:59")));
  });

  it("records a failed check and asks again 15 s after it answered, not at once", () => {
    const result = run({
      now: "09:58:20",
      botRunning: false,
      memory: memory({ ...notStarted, preJoin: checked("09:59", "pending") }),
      session: calendarSession("09:59", target("10:00")),
      message: calendarChecked("09:59", "unavailable"),
    });

    assert.deepStrictEqual(outcome(result).commands, []);
    assert.deepStrictEqual(result.memory.preJoin, checked("09:59", "unavailable", "09:58:20"));
    assert.strictEqual(wakesAt(result), iso(at("09:58:35")));
  });

  it("ignores the outcome of a check for an earlier scheduled time", () => {
    const result = run({
      now: "10:58",
      botRunning: false,
      memory: memory({ ...notStarted, preJoin: checked("10:59", "pending", "10:58") }),
      session: calendarSession("10:59", target("11:00")),
      message: calendarChecked("09:59", "checked"),
    });

    assert.deepStrictEqual(result.memory.preJoin, checked("10:59", "pending", "10:58"));
  });

  it("asks again 15 s after the calendar could not be checked", () => {
    const failed = {
      botRunning: false,
      memory: memory({ ...notStarted, preJoin: checked("09:59", "unavailable") }),
      session: calendarSession("09:59", target("10:00")),
    };

    assert.deepStrictEqual(outcome(run({ ...failed, now: "09:58:14" })).commands, []);
    assert.deepStrictEqual(outcome(run({ ...failed, now: "09:58:15" })).commands, [
      "CheckCalendar",
    ]);
  });

  it("starts the Bot at the scheduled time after the check", () => {
    const result = run({
      now: "09:59",
      botRunning: false,
      memory: memory({ ...notStarted, preJoin: checked("09:59", "checked") }),
      session: calendarSession("09:59", target("10:00")),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "starting",
      reason: "bot_started",
      commands: ["StartBot"],
    });
    assert.isTrue(Option.isNone(changeOf(result).detail));
    assert.strictEqual(launchOf(result).attempt, 1);
  });

  it("starts the Bot when the check answers after the scheduled time", () => {
    const result = run({
      now: "09:59:05",
      botRunning: false,
      memory: memory({ ...notStarted, preJoin: checked("09:59", "pending", "09:59") }),
      session: calendarSession("09:59", target("10:00")),
      message: calendarChecked("09:59", "checked"),
    });

    assert.deepStrictEqual(outcome(result).commands, ["StartBot"]);
    assert.isTrue(Option.isNone(changeOf(result).detail));
  });

  it("starts the Bot on time with the stored Meeting when the calendar cannot be checked", () => {
    const result = run({
      now: "09:59",
      botRunning: false,
      memory: memory({ ...notStarted, preJoin: checked("09:59", "unavailable", "09:58:45") }),
      session: calendarSession("09:59", target("10:00")),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "starting",
      reason: "bot_started",
      commands: ["StartBot"],
    });
    assert.strictEqual(Option.getOrThrow(changeOf(result).detail), "calendar not checked");
  });

  it("starts the Bot on time when a check never answered", () => {
    const result = run({
      now: "09:59",
      botRunning: false,
      memory: memory({ ...notStarted, preJoin: checked("09:59", "pending") }),
      session: calendarSession("09:59", target("10:00")),
    });

    assert.deepStrictEqual(outcome(result).commands, ["StartBot"]);
    assert.strictEqual(Option.getOrThrow(changeOf(result).detail), "calendar not checked");
  });

  it("checks the calendar first when the scheduled time passed without a check", () => {
    const result = run({
      now: "10:05",
      botRunning: false,
      memory: notStarted,
      session: calendarSession("09:59", target("10:00")),
    });

    assert.deepStrictEqual(outcome(result).commands, ["CheckCalendar"]);
  });

  it("asks again after a Reschedule", () => {
    const result = run({
      now: "10:58",
      botRunning: false,
      memory: memory({ ...notStarted, preJoin: checked("09:59", "checked") }),
      session: calendarSession("10:59", target("11:00")),
    });

    assert.deepStrictEqual(outcome(result).commands, ["CheckCalendar"]);
  });

  it("never asks the calendar about an Ad-hoc Meeting", () => {
    const result = run({ now: "09:58", botRunning: false, memory: notStarted });

    assert.deepStrictEqual(outcome(result).commands, []);
    assert.strictEqual(wakesAt(result), iso(at("10:00")));
  });
});

describe("step: a calendar Meeting while its Bot joins", () => {
  const joining = (state: "starting" | "in_lobby", calendar: CalendarTarget) =>
    calendarSession("09:59", calendar, { state, attempt: 1 });

  const waiting = memory({
    waitingSince: Option.some(at("09:59")),
    lastReportAt: Option.some(at("10:04:50")),
  });

  for (const state of ["starting", "in_lobby"] as const) {
    it(`asks a ${state} Bot to leave when the Meeting is cancelled`, () => {
      const result = run({
        now: "10:05",
        memory: waiting,
        session: joining(state, target("10:00", { standing: "cancelled" })),
      });

      assert.deepStrictEqual(outcome(result), {
        state: "cancelled",
        reason: "meeting_cancelled",
        commands: ["StopBot"],
      });
    });

    it(`sends a ${state} Bot back to scheduled when the Meeting moved later`, () => {
      const result = run({
        now: "10:05",
        memory: waiting,
        session: joining(state, target("11:00")),
      });

      assert.deepStrictEqual(outcome(result), {
        state: "scheduled",
        reason: "rescheduled",
        commands: ["KillBot"],
      });
      assert.strictEqual(
        iso(Option.getOrThrow(Option.fromUndefinedOr(changeOf(result).scheduledFor))),
        iso(at("10:59")),
      );
      assert.isTrue(Option.isNone(result.memory.waitingSince));
      assert.strictEqual(result.memory.attempt, 1);
    });
  }

  it("sends a Bot in the lobby to the new Meeting Link", () => {
    const result = run({
      now: "10:05",
      memory: waiting,
      session: joining("in_lobby", target("10:00", { link: teamsLink })),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "scheduled",
      reason: "calendar_updated",
      commands: ["KillBot"],
    });
    assert.strictEqual(changeOf(result).link, teamsLink);
  });

  it("kills no Bot that already stopped", () => {
    const result = run({
      now: "10:05",
      botRunning: false,
      memory: waiting,
      session: joining("in_lobby", target("11:00")),
    });

    assert.deepStrictEqual(outcome(result), {
      state: "scheduled",
      reason: "rescheduled",
      commands: [],
    });
  });

  const stays = [
    { label: "moved earlier", startsAt: "09:30" },
    { label: "moved later to within 2 minutes from now", startsAt: "10:08" },
  ] as const;

  for (const { label, startsAt } of stays) {
    it(`keeps a Bot waiting in the lobby when the Meeting ${label}`, () => {
      const result = run({
        now: "10:05",
        memory: waiting,
        session: joining("in_lobby", target(startsAt)),
      });

      assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: [] });
    });
  }

  it("keeps a Bot in the lobby under the name it joined with", () => {
    const result = run({
      now: "10:05",
      memory: waiting,
      session: joining("in_lobby", target("10:00", { notetakerName: "Ben Ito Notetaker" })),
    });

    assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: [] });
  });

  it("starts the next attempt after a Reschedule, so the killed Bot's reports are stale", () => {
    const restarted = run({
      now: "10:59",
      botRunning: false,
      memory: memory({ attempt: 1, preJoin: checked("10:59", "checked", "10:58") }),
      session: calendarSession("10:59", target("11:00"), { attempt: 1 }),
    });

    assert.strictEqual(launchOf(restarted).attempt, 2);

    const late = run({
      now: "10:59:10",
      session: calendarSession("10:59", target("11:00"), { state: "starting", attempt: 2 }),
      memory: restarted.memory,
      message: reported(1, 9, BotReport.cases.NotAdmitted.make({})),
    });

    assert.strictEqual(late.receipt, "stale_attempt");
    assert.isTrue(Option.isNone(late.change));
  });
});

describe("step: a calendar Meeting after its Bot joined", () => {
  const changes = [
    { label: "cancelled", calendar: target("10:00", { standing: "cancelled" }) },
    { label: "moved", calendar: target("11:00") },
    { label: "given a new Meeting Link", calendar: target("10:00", { link: teamsLink }) },
  ] as const;

  for (const { label, calendar } of changes) {
    it(`keeps recording when the Meeting is ${label}`, () => {
      const result = run({
        now: "10:20",
        memory: memory({ lastReportAt: Option.some(at("10:19:50")) }),
        session: calendarSession("09:59", calendar, {
          state: "recording",
          recordingStartedAt: Option.some(at("10:02")),
        }),
      });

      assert.deepStrictEqual(outcome(result), { state: null, reason: null, commands: [] });
    });
  }
});

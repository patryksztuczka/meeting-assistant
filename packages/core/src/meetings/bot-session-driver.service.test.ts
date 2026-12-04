import { assert, describe, it } from "@effect/vitest";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { BotReport } from "@meeting-assistant/domain/meetings/bot-protocol";
import type { BotLaunch, BotReportEnvelope } from "@meeting-assistant/domain/meetings/bot-protocol";
import { BotSessionId, MeetingId, MeetingLink } from "@meeting-assistant/domain/meetings/meeting";
import { DateTime, Duration, Effect, Exit, Fiber, Layer, Option, Ref } from "effect";
import { TestClock } from "effect/testing";

import { CalendarUnavailableError, ICalUId } from "../calendar/index.ts";
import { defaultOrganizationPolicy, leaveRulesOf } from "../organization/index.ts";
import { BotRunner } from "./bot-runner.ts";
import { BotSessionDriver } from "./bot-session-driver.service.ts";
import { BotSessionHost } from "./bot-session-host.ts";
import { BotSessionMessage, TranscriptionOutcome } from "./bot-session-machine.ts";
import type { DriverMemory } from "./bot-session-machine.ts";
import { MeetingStore } from "./meeting.store.ts";
import type {
  BotSessionRecord,
  CalendarTarget,
  MeetingStoreApi,
  SessionChange,
} from "./meeting.store.ts";
import {
  BotStartError,
  RecordingStoppedPublishError,
  RecordingWriteError,
} from "./meetings.errors.ts";
import type { BotSessionUnavailableError, RecordingPartRejectedError } from "./meetings.errors.ts";
import { PreJoinCheck } from "./pre-join-check.ts";
import type { PreJoinCheckApi } from "./pre-join-check.ts";
import { RecordingArchive, RecordingPart } from "./recording-archive.ts";
import { RecordingStoppedPublisher } from "./recording-stopped.ts";

const botSessionId = BotSessionId.make("8a5f1c9e-3b2d-4e7f-9a1b-2c3d4e5f6a7b");

const at = (time: string) =>
  DateTime.makeUnsafe(`2026-12-04T${time.length === 5 ? `${time}:00` : time}.000Z`);

const iso = (time: DateTime.Utc) => DateTime.formatIso(time);

const scheduledSession: BotSessionRecord = {
  id: botSessionId,
  meetingId: MeetingId.make("1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f"),
  state: "scheduled",
  version: 1,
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
};

const ana = UserId.make("user-ana");

const wake = BotSessionMessage.cases.Wake.make({});

const reported = (attempt: number, seq: number, report: BotReport) => {
  const envelope: BotReportEnvelope = { protocol: 1, attempt, seq, at: at("10:00"), report };

  return BotSessionMessage.cases.BotReported.make({ envelope });
};

const heartbeat = (attempt: number, seq: number) =>
  reported(attempt, seq, BotReport.cases.Heartbeat.make({ participants: 2, lastChunkSeq: null }));

const chunk = (attempt: number, seq: number) =>
  RecordingPart.cases.AudioChunk.make({
    attempt,
    seq,
    startedAt: at("10:00"),
    durationMs: 30_000,
    bytes: new Uint8Array([1, 2, 3]),
  });

interface WorldOptions {
  readonly session?: BotSessionRecord;
  readonly memory?: Option.Option<DriverMemory>;
  readonly running?: boolean;
  readonly store?: (world: World) => Partial<MeetingStoreApi>;
  readonly startFails?: boolean;
  readonly archiveFails?: boolean;
  readonly saveFailsOnce?: boolean;
  readonly preJoin?: (world: World) => PreJoinCheckApi["check"];
}

interface World {
  readonly postgres: Ref.Ref<BotSessionRecord>;
  readonly postgresUp: Ref.Ref<boolean>;
  readonly memory: Ref.Ref<Option.Option<DriverMemory>>;
  readonly alarm: Ref.Ref<Option.Option<DateTime.Utc>>;
  readonly running: Ref.Ref<boolean>;
  readonly publishFails: Ref.Ref<boolean>;
  readonly saveFails: Ref.Ref<boolean>;
  readonly log: Ref.Ref<ReadonlyArray<string>>;
  readonly changes: Ref.Ref<ReadonlyArray<SessionChange>>;
  readonly launches: Ref.Ref<ReadonlyArray<BotLaunch>>;
  readonly starts: Ref.Ref<ReadonlyArray<DateTime.Utc>>;
}

const record = (world: World, entry: string) => Ref.update(world.log, (log) => [...log, entry]);

const whilePostgresUp = <A>(world: World, effect: Effect.Effect<A>) =>
  Effect.flatMap(Ref.get(world.postgresUp), (up) => (up ? effect : Effect.die("Postgres is down")));

const postgresStore = (world: World): Partial<MeetingStoreApi> => ({
  loadBotSession: () => whilePostgresUp(world, Effect.asSome(Ref.get(world.postgres))),
  commitChange: (_, expectedVersion, change) =>
    whilePostgresUp(
      world,
      Effect.gen(function* () {
        const current = yield* Ref.get(world.postgres);

        if (current.version !== expectedVersion) {
          return "stale" as const;
        }

        yield* Ref.set(world.postgres, {
          ...current,
          state: change.state,
          version: current.version + 1,
          attempt: change.attempt ?? current.attempt,
          scheduledFor: change.scheduledFor ?? current.scheduledFor,
          link: change.link ?? current.link,
          notetakerName: change.notetakerName ?? current.notetakerName,
          chatMessage: change.chatMessage ?? current.chatMessage,
        });
        yield* Ref.update(world.changes, (changes) => [...changes, change]);
        yield* record(world, `commit:${change.state}:${change.reason}`);

        return "committed" as const;
      }),
    ),
});

const makeWorld = (options: WorldOptions) =>
  Effect.gen(function* () {
    const world: World = {
      postgres: yield* Ref.make(options.session ?? scheduledSession),
      postgresUp: yield* Ref.make(true),
      memory: yield* Ref.make(options.memory ?? Option.none<DriverMemory>()),
      alarm: yield* Ref.make(Option.none<DateTime.Utc>()),
      running: yield* Ref.make(options.running ?? false),
      publishFails: yield* Ref.make(false),
      saveFails: yield* Ref.make(options.saveFailsOnce ?? false),
      log: yield* Ref.make<ReadonlyArray<string>>([]),
      changes: yield* Ref.make<ReadonlyArray<SessionChange>>([]),
      launches: yield* Ref.make<ReadonlyArray<BotLaunch>>([]),
      starts: yield* Ref.make<ReadonlyArray<DateTime.Utc>>([]),
    };

    const host = Layer.succeed(BotSessionHost, {
      botSessionId,
      loadMemory: Ref.get(world.memory),
      saveMemory: (memory) =>
        Effect.flatMap(Ref.getAndSet(world.saveFails, false), (fails) =>
          fails
            ? Effect.die("the Durable Object was evicted")
            : Ref.set(world.memory, Option.some(memory)),
        ),
      wakeAt: (wakeAt) => Ref.set(world.alarm, wakeAt),
      forget: Effect.andThen(
        Ref.set(world.memory, Option.none()),
        Ref.set(world.alarm, Option.none()),
      ),
    });

    const runner = Layer.succeed(BotRunner, {
      observe: Effect.map(Ref.get(world.running), (running) => ({ running })),
      start: (launch) =>
        options.startFails
          ? Effect.fail(
              new BotStartError({ botSessionId, attempt: launch.attempt, cause: "no capacity" }),
            )
          : Effect.andThen(
              record(world, `start:${launch.attempt}`),
              Ref.set(world.running, true),
            ).pipe(
              Effect.andThen(Ref.update(world.launches, (launches) => [...launches, launch])),
              Effect.andThen(DateTime.now),
              Effect.flatMap((now) => Ref.update(world.starts, (starts) => [...starts, now])),
            ),
      stop: record(world, "stop"),
      kill: Effect.andThen(record(world, "kill"), Ref.set(world.running, false)),
    });

    const archive = Layer.mock(RecordingArchive, {
      put: (id, part) =>
        options.archiveFails
          ? Effect.fail(new RecordingWriteError({ botSessionId: id, cause: "R2 is down" }))
          : record(world, `put:${part._tag}:${part.attempt}:${part.seq}`),
    });

    const publisher = Layer.succeed(RecordingStoppedPublisher, {
      publish: ({ botSessionId: id }) =>
        Effect.flatMap(Ref.get(world.publishFails), (fails) =>
          fails
            ? Effect.fail(
                new RecordingStoppedPublishError({ botSessionId: id, cause: "queue is down" }),
              )
            : record(world, "publish"),
        ),
    });

    const store = Layer.mock(MeetingStore, (options.store ?? postgresStore)(world));

    const preJoin = Layer.succeed(PreJoinCheck, {
      check: (options.preJoin ?? ((current) => (iCalUId) => record(current, `check:${iCalUId}`)))(
        world,
      ),
    });

    const driver = yield* BotSessionDriver.pipe(
      Effect.provide(
        BotSessionDriver.layer.pipe(
          Layer.provide(Layer.mergeAll(store, host, runner, archive, publisher, preJoin)),
        ),
      ),
    );

    return { world, driver };
  });

const atTime = (time: string) => TestClock.setTime(DateTime.toEpochMillis(at(time)));

const memoryOf = (world: World) => Effect.map(Ref.get(world.memory), Option.getOrThrow);

describe("BotSessionDriver.receive", () => {
  it.effect("tells the Bot whether its report was taken, stale or of an unknown kind", () =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const { driver } = yield* makeWorld({});

      yield* driver.receive(wake);

      const receipts = [
        yield* driver.receive(heartbeat(1, 0)),
        yield* driver.receive(heartbeat(1, 0)),
        yield* driver.receive(
          BotSessionMessage.cases.UnknownReport.make({ attempt: 1, seq: 1, tag: "Muted" }),
        ),
      ];

      assert.deepStrictEqual(receipts, ["accepted", "accepted", "unknown_report"]);
    }),
  );

  it.effect("answers stale to a report from an attempt it replaced", () =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const { world, driver } = yield* makeWorld({});

      yield* driver.receive(wake);
      yield* Ref.set(world.running, false);
      yield* atTime("10:00:15");
      yield* driver.receive(wake);

      assert.strictEqual(yield* driver.receive(heartbeat(1, 3)), "stale_attempt");
      assert.strictEqual(yield* driver.receive(heartbeat(2, 0)), "accepted");
    }),
  );

  it.effect("starts the first Bot only after the start is committed", () =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const { world, driver } = yield* makeWorld({});

      yield* driver.receive(wake);

      assert.deepStrictEqual(yield* Ref.get(world.log), ["commit:starting:bot_started", "start:1"]);
      assert.strictEqual((yield* memoryOf(world)).attempt, 1);
      assert.strictEqual(iso(Option.getOrThrow(yield* Ref.get(world.alarm))), iso(at("10:00:15")));
    }),
  );

  it.effect("starts one Bot however often it is woken", () =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const { world, driver } = yield* makeWorld({});

      yield* driver.receive(wake);
      yield* driver.receive(wake);

      assert.deepStrictEqual(yield* Ref.get(world.log), ["commit:starting:bot_started", "start:1"]);
    }),
  );

  it.effect("waits for the scheduled time when woken early", () =>
    Effect.gen(function* () {
      yield* atTime("09:40");
      const { world, driver } = yield* makeWorld({});

      yield* driver.receive(wake);

      assert.deepStrictEqual(yield* Ref.get(world.log), []);
      assert.strictEqual(iso(Option.getOrThrow(yield* Ref.get(world.alarm))), iso(at("10:00")));
    }),
  );

  it.effect("keeps taking heartbeats while Postgres is down", () =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const { world, driver } = yield* makeWorld({});

      yield* driver.receive(wake);
      yield* Ref.set(world.postgresUp, false);
      yield* atTime("10:00:10");
      yield* driver.receive(heartbeat(1, 0));

      const memory = yield* memoryOf(world);

      assert.strictEqual(memory.lastReportSeq, 0);
      assert.strictEqual(iso(Option.getOrThrow(memory.lastReportAt)), iso(at("10:00:10")));
    }),
  );

  it.effect("decides again on the fresh Bot Session when its commit is stale", () =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const { world, driver } = yield* makeWorld({});

      yield* driver.receive(wake);
      yield* Ref.update(world.postgres, (session) => ({
        ...session,
        version: session.version + 5,
      }));
      yield* atTime("10:00:20");
      yield* driver.receive(reported(1, 0, BotReport.cases.InLobby.make({})));

      assert.strictEqual((yield* Ref.get(world.postgres)).state, "in_lobby");
    }),
  );

  it.effect("fails as unavailable and runs no command when the commit is stale twice", () =>
    Effect.gen(function* () {
      yield* atTime("10:00");

      const { world, driver } = yield* makeWorld({
        store: (world) => ({
          ...postgresStore(world),
          commitChange: () => Effect.succeed("stale"),
        }),
      });

      const error = yield* Effect.flip(driver.receive(wake));

      assert.strictEqual(error._tag, "BotSessionUnavailableError");
      assert.deepStrictEqual(yield* Ref.get(world.log), []);
    }),
  );

  it.effect("tries a Bot that failed to start again as a lost container", () =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const { world, driver } = yield* makeWorld({ startFails: true });

      yield* driver.receive(wake);
      yield* atTime("10:00:15");
      yield* driver.receive(wake);

      assert.deepStrictEqual(yield* Ref.get(world.log), [
        "commit:starting:bot_started",
        "commit:starting:container_lost",
      ]);
      assert.strictEqual((yield* memoryOf(world)).attempt, 2);
    }),
  );

  it.effect("asks for the Transcript once the Bot has exited, and again if asking failed", () =>
    Effect.gen(function* () {
      yield* atTime("11:00");

      const { world, driver } = yield* makeWorld({
        session: { ...scheduledSession, state: "processing" },
      });

      yield* Ref.set(world.publishFails, true);
      yield* driver.receive(wake);

      assert.strictEqual(iso(Option.getOrThrow(yield* Ref.get(world.alarm))), iso(at("11:00:15")));

      yield* Ref.set(world.publishFails, false);
      yield* atTime("11:00:15");
      yield* driver.receive(wake);
      yield* driver.receive(wake);

      assert.deepStrictEqual(yield* Ref.get(world.log), ["publish"]);
    }),
  );

  it.effect("forgets its memory and stops waking once the session has ended", () =>
    Effect.gen(function* () {
      yield* atTime("11:10");

      const { world, driver } = yield* makeWorld({
        session: { ...scheduledSession, state: "processing" },
      });

      yield* driver.receive(wake);
      yield* driver.receive(
        BotSessionMessage.cases.TranscriptionFinished.make({
          outcome: TranscriptionOutcome.cases.Transcribed.make({}),
        }),
      );

      assert.strictEqual((yield* Ref.get(world.postgres)).state, "done");
      assert.isTrue(Option.isNone(yield* Ref.get(world.memory)));
      assert.isTrue(Option.isNone(yield* Ref.get(world.alarm)));
    }),
  );

  it.effect("cancels a recording session whose memory was lost and asks its Bot to leave", () =>
    Effect.gen(function* () {
      yield* atTime("10:30");

      const { world, driver } = yield* makeWorld({
        session: {
          ...scheduledSession,
          state: "recording",
          recordingStartedAt: Option.some(at("10:05")),
        },
        running: true,
      });

      yield* driver.receive(BotSessionMessage.cases.Cancel.make({ by: ana }));

      assert.deepStrictEqual(yield* Ref.get(world.log), [
        "commit:cancelled:cancelled_by_owner",
        "stop",
      ]);
    }),
  );

  it.effect(
    "rebuilds lost memory from Postgres and restarts a lost Bot with the next attempt",
    () =>
      Effect.gen(function* () {
        yield* atTime("10:30");

        const { world, driver } = yield* makeWorld({
          session: {
            ...scheduledSession,
            state: "recording",
            attempt: 2,
            recordingStartedAt: Option.some(at("10:05")),
          },
        });

        yield* driver.receive(wake);

        assert.deepStrictEqual(yield* Ref.get(world.log), [
          "commit:recording:container_lost",
          "start:3",
        ]);
        assert.strictEqual((yield* memoryOf(world)).attempt, 3);
        assert.strictEqual((yield* Ref.get(world.postgres)).attempt, 3);
      }),
  );

  it.effect("rebuilds lost memory and leaves a running Bot alone", () =>
    Effect.gen(function* () {
      yield* atTime("10:30");

      const { world, driver } = yield* makeWorld({
        session: {
          ...scheduledSession,
          state: "recording",
          attempt: 2,
          recordingStartedAt: Option.some(at("10:05")),
        },
        running: true,
      });

      yield* driver.receive(wake);
      yield* atTime("10:30:10");
      yield* driver.receive(heartbeat(2, 40));

      const memory = yield* memoryOf(world);

      assert.deepStrictEqual(yield* Ref.get(world.log), []);
      assert.strictEqual(memory.attempt, 2);
      assert.strictEqual(memory.lastReportSeq, 40);
      assert.strictEqual(iso(Option.getOrThrow(yield* Ref.get(world.alarm))), iso(at("10:30:25")));
    }),
  );

  it.effect("takes a report without memory instead of dropping it", () =>
    Effect.gen(function* () {
      yield* atTime("10:01");

      const { world, driver } = yield* makeWorld({
        session: { ...scheduledSession, state: "starting", attempt: 1 },
        running: true,
      });

      yield* driver.receive(reported(1, 0, BotReport.cases.InLobby.make({})));

      assert.deepStrictEqual(yield* Ref.get(world.log), ["commit:in_lobby:lobby_reached"]);
    }),
  );

  it.effect("drops memory that is behind the attempt in Postgres", () =>
    Effect.gen(function* () {
      yield* atTime("10:30");

      const { world, driver } = yield* makeWorld({
        session: {
          ...scheduledSession,
          state: "recording",
          attempt: 2,
          recordingStartedAt: Option.some(at("10:05")),
        },
        memory: Option.some({
          attempt: 1,
          attemptStartedAt: Option.some(at("10:00")),
          lastReportAt: Option.some(at("10:29:55")),
          lastReportSeq: 12,
          restarts: [],
          stopRequestedAt: Option.none(),
          transcriptionRequestedAt: Option.none(),
          waitingSince: Option.none(),
          preJoin: Option.none(),
        }),
      });

      yield* driver.receive(wake);

      assert.deepStrictEqual(yield* Ref.get(world.log), [
        "commit:recording:container_lost",
        "start:3",
      ]);
    }),
  );

  it.effect("leaves an alarm when it stops between the commit and saving its memory", () =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const { world, driver } = yield* makeWorld({ saveFailsOnce: true });

      const stopped = yield* Effect.exit(driver.receive(wake));

      assert.isTrue(Exit.hasDies(stopped));
      assert.strictEqual((yield* Ref.get(world.postgres)).state, "starting");
      assert.isTrue(Option.isNone(yield* Ref.get(world.memory)));
      assert.strictEqual(iso(Option.getOrThrow(yield* Ref.get(world.alarm))), iso(at("10:00:15")));

      const restarted = yield* makeWorld({ session: yield* Ref.get(world.postgres) });
      yield* atTime("10:00:15");
      yield* restarted.driver.receive(wake);

      assert.deepStrictEqual(yield* Ref.get(restarted.world.log), [
        "commit:starting:container_lost",
        "start:2",
      ]);
      assert.strictEqual((yield* memoryOf(restarted.world)).attempt, 2);
    }),
  );

  it.effect("hands a cancelled Recording over once its Bot has left, then forgets", () =>
    Effect.gen(function* () {
      yield* atTime("10:30");

      const { world, driver } = yield* makeWorld({
        session: {
          ...scheduledSession,
          state: "recording",
          attempt: 1,
          recordingStartedAt: Option.some(at("10:05")),
        },
        running: true,
      });

      yield* driver.receive(BotSessionMessage.cases.Cancel.make({ by: ana }));
      yield* Ref.set(world.running, false);
      yield* atTime("10:30:15");
      yield* driver.receive(wake);

      assert.deepStrictEqual(yield* Ref.get(world.log), [
        "commit:cancelled:cancelled_by_owner",
        "stop",
        "publish",
      ]);
      assert.strictEqual(iso(Option.getOrThrow(yield* Ref.get(world.alarm))), iso(at("10:30:30")));

      yield* atTime("10:30:30");
      yield* driver.receive(wake);

      assert.deepStrictEqual((yield* Ref.get(world.log)).length, 3);
      assert.isTrue(Option.isNone(yield* Ref.get(world.memory)));
      assert.isTrue(Option.isNone(yield* Ref.get(world.alarm)));
    }),
  );

  it.effect("kills a leftover Bot before forgetting a Bot Session that no longer exists", () =>
    Effect.gen(function* () {
      yield* atTime("10:30");

      const { world, driver } = yield* makeWorld({
        store: () => ({ loadBotSession: () => Effect.succeedNone }),
        memory: Option.some({
          attempt: 1,
          attemptStartedAt: Option.some(at("10:00")),
          lastReportAt: Option.some(at("10:29:55")),
          lastReportSeq: 12,
          restarts: [],
          stopRequestedAt: Option.none(),
          transcriptionRequestedAt: Option.none(),
          waitingSince: Option.none(),
          preJoin: Option.none(),
        }),
        running: true,
      });

      const receipt = yield* driver.receive(wake);

      assert.strictEqual(receipt, "unknown_session");
      assert.deepStrictEqual(yield* Ref.get(world.log), ["kill"]);
      assert.isFalse(yield* Ref.get(world.running));
      assert.isTrue(Option.isNone(yield* Ref.get(world.memory)));
    }),
  );

  it.effect("kills the Bot and forgets when its Bot Session vanishes before a commit", () =>
    Effect.gen(function* () {
      yield* atTime("10:30");

      const recording: BotSessionRecord = {
        ...scheduledSession,
        state: "recording",
        attempt: 1,
        recordingStartedAt: Option.some(at("10:05")),
      };

      const exists = yield* Ref.make(true);

      const { world, driver } = yield* makeWorld({
        session: recording,
        running: true,
        store: () => ({
          loadBotSession: () =>
            Effect.map(Ref.get(exists), (found) =>
              found ? Option.some(recording) : Option.none(),
            ),
          commitChange: () => Effect.succeed("stale" as const),
        }),
      });

      yield* driver.receive(heartbeat(1, 0));
      yield* Ref.set(exists, false);

      const receipt = yield* driver.receive(
        reported(1, 1, BotReport.cases.Left.make({ reason: "stop_signal" })),
      );

      assert.strictEqual(receipt, "unknown_session");
      assert.deepStrictEqual(yield* Ref.get(world.log), ["kill"]);
      assert.isTrue(Option.isNone(yield* Ref.get(world.memory)));
      assert.isTrue(Option.isNone(yield* Ref.get(world.alarm)));
    }),
  );

  it.effect("forgets its memory when the Bot Session no longer exists", () =>
    Effect.gen(function* () {
      yield* atTime("10:30");

      const { world, driver } = yield* makeWorld({
        store: () => ({ loadBotSession: () => Effect.succeedNone }),
      });

      const receipt = yield* driver.receive(wake);

      assert.strictEqual(receipt, "unknown_session");
      assert.deepStrictEqual(yield* Ref.get(world.log), []);
      assert.isTrue(Option.isNone(yield* Ref.get(world.alarm)));
    }),
  );
});

const rejection = (
  accept: Effect.Effect<void, RecordingPartRejectedError | BotSessionUnavailableError>,
) =>
  accept.pipe(
    Effect.as("accepted"),
    Effect.catchTag("RecordingPartRejectedError", (error) => Effect.succeed(error.reason)),
  );

const iCalUId = ICalUId.make("040000008200E00074C5B7101A82E00800000000F0C9F3");

const teamsLink = MeetingLink.make("https://teams.microsoft.com/meet/4387520962?p=Xc9Rk2");

const meetingAt = (startsAt: string, overrides: Partial<CalendarTarget> = {}): CalendarTarget => ({
  iCalUId,
  startsAt: at(startsAt),
  link: scheduledSession.link,
  notetakerName: scheduledSession.notetakerName,
  chatMessage: scheduledSession.chatMessage,
  standing: "attend",
  ...overrides,
});

const calendarSession: BotSessionRecord = {
  ...scheduledSession,
  scheduledFor: at("09:59"),
  target: Option.some(meetingAt("10:00")),
};

const planned = (world: World, target: CalendarTarget) =>
  Ref.update(world.postgres, (session) => ({ ...session, target: Option.some(target) }));

const MAX_ALARMS = 40;

const fireAlarmsUntil = (world: World, driver: BotSessionDriver["Service"], until: string) =>
  Effect.gen(function* () {
    for (let fired = 0; fired < MAX_ALARMS; fired += 1) {
      const alarm = yield* Ref.get(world.alarm);

      if (Option.isNone(alarm) || DateTime.isGreaterThan(alarm.value, at(until))) {
        return;
      }

      yield* TestClock.setTime(DateTime.toEpochMillis(alarm.value));
      yield* driver.receive(wake);
    }
  });

const startTimes = (world: World) => Effect.map(Ref.get(world.starts), (starts) => starts.map(iso));

describe("BotSessionDriver.receive: a calendar Meeting", () => {
  it.effect("asks the calendar 2 minutes before the start and starts the Bot on time", () =>
    Effect.gen(function* () {
      yield* atTime("09:00");
      const { world, driver } = yield* makeWorld({ session: calendarSession });

      yield* driver.receive(wake);
      yield* fireAlarmsUntil(world, driver, "10:00");

      assert.deepStrictEqual(yield* Ref.get(world.log), [
        `check:${iCalUId}`,
        "commit:starting:bot_started",
        "start:1",
      ]);
      assert.deepStrictEqual(yield* startTimes(world), [iso(at("09:59"))]);
    }),
  );

  const moves = [
    { label: "60 minutes later", movedAt: "09:42", startsAt: "11:00", joinsAt: "10:59" },
    { label: "30 minutes later", movedAt: "09:42", startsAt: "10:30", joinsAt: "10:29" },
    { label: "30 minutes earlier", movedAt: "09:20", startsAt: "09:30", joinsAt: "09:29" },
    { label: "5 minutes before the start", movedAt: "09:55", startsAt: "10:30", joinsAt: "10:29" },
  ] as const;

  for (const { label, movedAt, startsAt, joinsAt } of moves) {
    it.effect(`sends one Notetaker at the new time when the Meeting moved ${label}`, () =>
      Effect.gen(function* () {
        yield* atTime("09:00");
        const { world, driver } = yield* makeWorld({ session: calendarSession });

        yield* driver.receive(wake);
        yield* fireAlarmsUntil(world, driver, movedAt);
        yield* atTime(movedAt);
        yield* planned(world, meetingAt(startsAt));
        yield* driver.receive(wake);
        yield* fireAlarmsUntil(world, driver, joinsAt);

        assert.deepStrictEqual(yield* startTimes(world), [iso(at(joinsAt))]);
        assert.strictEqual(
          Option.getOrThrow((yield* Ref.get(world.changes))[0]?.detail ?? Option.none()),
          `10:00 to ${startsAt}; the Notetaker joins at ${joinsAt}`,
        );
      }),
    );
  }

  it.effect("finds a move nobody reported in the Pre-join check and joins at the new time", () =>
    Effect.gen(function* () {
      yield* atTime("09:00");

      const { world, driver } = yield* makeWorld({
        session: calendarSession,
        preJoin: (current) => (checked) =>
          Effect.andThen(record(current, `check:${checked}`), planned(current, meetingAt("11:00"))),
      });

      yield* driver.receive(wake);
      yield* fireAlarmsUntil(world, driver, "10:59");

      assert.deepStrictEqual(yield* Ref.get(world.log), [
        `check:${iCalUId}`,
        "commit:scheduled:rescheduled",
        `check:${iCalUId}`,
        "commit:starting:bot_started",
        "start:1",
      ]);
      assert.deepStrictEqual(yield* startTimes(world), [iso(at("10:59"))]);
    }),
  );

  it.effect("sends no Notetaker to a Meeting the Pre-join check finds cancelled", () =>
    Effect.gen(function* () {
      yield* atTime("09:58");

      const { world, driver } = yield* makeWorld({
        session: calendarSession,
        preJoin: (current) => () => planned(current, meetingAt("10:00", { standing: "cancelled" })),
      });

      yield* driver.receive(wake);
      yield* fireAlarmsUntil(world, driver, "11:00");

      assert.deepStrictEqual(yield* Ref.get(world.log), ["commit:cancelled:meeting_cancelled"]);
      assert.deepStrictEqual(yield* startTimes(world), []);
      assert.isTrue(Option.isNone(yield* Ref.get(world.alarm)));
    }),
  );

  it.effect("joins the new Meeting Link the Pre-join check finds", () =>
    Effect.gen(function* () {
      yield* atTime("09:58");

      const { world, driver } = yield* makeWorld({
        session: calendarSession,
        preJoin: (current) => () => planned(current, meetingAt("10:00", { link: teamsLink })),
      });

      yield* driver.receive(wake);
      yield* fireAlarmsUntil(world, driver, "10:00");

      const launches = yield* Ref.get(world.launches);

      assert.deepStrictEqual(
        launches.map((launch) => launch.meetingLink),
        [teamsLink],
      );
    }),
  );

  it.effect("starts the Bot on time with the stored Meeting when the calendar cannot be read", () =>
    Effect.gen(function* () {
      yield* atTime("09:58");

      const { world, driver } = yield* makeWorld({
        session: calendarSession,
        preJoin: (current) => (checked) =>
          Effect.andThen(
            record(current, `check:${checked}`),
            Effect.fail(new CalendarUnavailableError({ iCalUId: checked, cause: "Graph is down" })),
          ),
      });

      yield* driver.receive(wake);
      yield* fireAlarmsUntil(world, driver, "10:00");

      const starts = (yield* Ref.get(world.changes)).filter(
        (change) => change.reason === "bot_started",
      );

      assert.deepStrictEqual(yield* startTimes(world), [iso(at("09:59"))]);
      assert.deepStrictEqual(
        starts.map((change) => Option.getOrNull(change.detail)),
        ["calendar not checked"],
      );
      assert.isAbove(
        (yield* Ref.get(world.log)).filter((entry) => entry.startsWith("check:")).length,
        1,
      );
    }),
  );

  it.effect("gives up on a Pre-join check that does not answer within 20 s", () =>
    Effect.gen(function* () {
      yield* atTime("09:58");

      const { world, driver } = yield* makeWorld({
        session: calendarSession,
        preJoin: () => () => Effect.never,
      });

      const receiving = yield* Effect.forkChild(driver.receive(wake));

      yield* TestClock.adjust(Duration.seconds(20));
      yield* Fiber.join(receiving);

      assert.strictEqual(
        Option.map((yield* memoryOf(world)).preJoin, (preJoin) => preJoin.outcome).pipe(
          Option.getOrNull,
        ),
        "unavailable",
      );
    }),
  );

  it.effect(
    "sends a Bot waiting in the lobby back to scheduled when its Meeting moves an hour",
    () =>
      Effect.gen(function* () {
        yield* atTime("10:05");

        const { world, driver } = yield* makeWorld({
          session: { ...calendarSession, state: "in_lobby", attempt: 1 },
          running: true,
          memory: Option.some({
            attempt: 1,
            attemptStartedAt: Option.some(at("09:59")),
            lastReportAt: Option.some(at("10:04:55")),
            lastReportSeq: 4,
            restarts: [],
            stopRequestedAt: Option.none(),
            transcriptionRequestedAt: Option.none(),
            waitingSince: Option.some(at("09:59")),
            preJoin: Option.none(),
          }),
        });

        yield* planned(world, meetingAt("11:00"));
        yield* driver.receive(wake);
        yield* fireAlarmsUntil(world, driver, "10:59");

        assert.deepStrictEqual(yield* Ref.get(world.log), [
          "commit:scheduled:rescheduled",
          "kill",
          `check:${iCalUId}`,
          "commit:starting:bot_started",
          "start:2",
        ]);
        assert.deepStrictEqual(yield* startTimes(world), [iso(at("10:59"))]);
      }),
  );

  it.effect("reschedules once however often the planner wakes it", () =>
    Effect.gen(function* () {
      yield* atTime("09:42");
      const { world, driver } = yield* makeWorld({ session: calendarSession });

      yield* planned(world, meetingAt("11:00"));
      yield* driver.receive(wake);
      yield* driver.receive(wake);

      assert.deepStrictEqual(yield* Ref.get(world.log), ["commit:scheduled:rescheduled"]);
    }),
  );

  it.effect("never asks the calendar about an Ad-hoc Meeting", () =>
    Effect.gen(function* () {
      yield* atTime("09:00");
      const { world, driver } = yield* makeWorld({});

      yield* driver.receive(wake);
      yield* fireAlarmsUntil(world, driver, "10:00");

      assert.deepStrictEqual(yield* Ref.get(world.log), ["commit:starting:bot_started", "start:1"]);
    }),
  );
});

describe("BotSessionDriver.acceptRecordingPart", () => {
  const started = (attempt: number) =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const setup = yield* makeWorld({});

      yield* setup.driver.receive(wake);

      for (let next = 2; next <= attempt; next += 1) {
        yield* Ref.set(setup.world.running, false);
        yield* setup.driver.receive(wake);
      }

      return setup;
    });

  it.effect("keeps audio from the current and earlier attempts without Postgres", () =>
    Effect.gen(function* () {
      const { world, driver } = yield* started(2);

      yield* Ref.set(world.postgresUp, false);
      yield* driver.acceptRecordingPart(chunk(2, 0));
      yield* driver.acceptRecordingPart(chunk(1, 7));

      assert.deepStrictEqual(
        (yield* Ref.get(world.log)).filter((entry) => entry.startsWith("put")),
        ["put:AudioChunk:2:0", "put:AudioChunk:1:7"],
      );
    }),
  );

  it.effect("counts a chunk from the current Bot as a sign of life", () =>
    Effect.gen(function* () {
      const { world, driver } = yield* started(1);

      yield* driver.receive(heartbeat(1, 0));
      yield* atTime("10:00:40");
      yield* driver.acceptRecordingPart(chunk(1, 0));
      yield* atTime("10:01:10");
      yield* driver.receive(wake);

      assert.deepStrictEqual(yield* Ref.get(world.log), [
        "commit:starting:bot_started",
        "start:1",
        "put:AudioChunk:1:0",
      ]);
    }),
  );

  it.effect("refuses a part from an attempt it never started", () =>
    Effect.gen(function* () {
      const { driver } = yield* started(1);

      assert.strictEqual(
        yield* rejection(driver.acceptRecordingPart(chunk(2, 0))),
        "unknown_attempt",
      );
    }),
  );

  it.effect("refuses a part once the session has ended", () =>
    Effect.gen(function* () {
      const { driver } = yield* started(1);

      yield* driver.receive(BotSessionMessage.cases.Cancel.make({ by: ana }));
      assert.strictEqual(
        yield* rejection(driver.acceptRecordingPart(chunk(1, 0))),
        "session_ended",
      );
    }),
  );

  it.effect("answers unavailable when the part cannot be written, so the Bot retries", () =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const { driver } = yield* makeWorld({ archiveFails: true });

      yield* driver.receive(wake);
      const error = yield* Effect.flip(driver.acceptRecordingPart(chunk(1, 0)));

      assert.strictEqual(error._tag, "BotSessionUnavailableError");
    }),
  );

  it.effect("keeps audio from the attempt in Postgres when its memory was lost", () =>
    Effect.gen(function* () {
      yield* atTime("10:30");

      const { world, driver } = yield* makeWorld({
        session: {
          ...scheduledSession,
          state: "recording",
          attempt: 2,
          recordingStartedAt: Option.some(at("10:05")),
        },
      });

      yield* driver.acceptRecordingPart(chunk(2, 9));

      assert.deepStrictEqual(yield* Ref.get(world.log), ["put:AudioChunk:2:9"]);
      assert.strictEqual(
        yield* rejection(driver.acceptRecordingPart(chunk(3, 0))),
        "unknown_attempt",
      );
    }),
  );

  it.effect("refuses a part for an ended Bot Session whose memory is gone", () =>
    Effect.gen(function* () {
      yield* atTime("11:30");

      const { driver } = yield* makeWorld({
        session: { ...scheduledSession, state: "done", attempt: 1 },
      });

      assert.strictEqual(
        yield* rejection(driver.acceptRecordingPart(chunk(1, 0))),
        "session_ended",
      );
    }),
  );
});

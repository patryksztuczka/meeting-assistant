import { assert, describe, it } from "@effect/vitest";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { BotReport } from "@meeting-assistant/domain/meetings/bot-protocol";
import type { BotReportEnvelope } from "@meeting-assistant/domain/meetings/bot-protocol";
import { BotSessionId, MeetingId, MeetingLink } from "@meeting-assistant/domain/meetings/meeting";
import { DateTime, Duration, Effect, Layer, Option, Ref } from "effect";
import { TestClock } from "effect/testing";

import { defaultOrganizationPolicy } from "../organization/index.ts";
import { BotRunner } from "./bot-runner.ts";
import { BotSessionDriver } from "./bot-session-driver.service.ts";
import { BotSessionHost } from "./bot-session-host.ts";
import { BotSessionMessage, TranscriptionOutcome } from "./bot-session-machine.ts";
import type { DriverMemory } from "./bot-session-machine.ts";
import { MeetingStore } from "./meeting.store.ts";
import type { BotSessionRecord, MeetingStoreApi } from "./meeting.store.ts";
import {
  BotStartError,
  RecordingStoppedPublishError,
  RecordingWriteError,
} from "./meetings.errors.ts";
import type { BotSessionUnavailableError, RecordingPartRejectedError } from "./meetings.errors.ts";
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
  rules: { lobbyTimeout: Duration.minutes(30), leaveRules: defaultOrganizationPolicy.leaveRules },
  meetingEndsAt: Option.none(),
  scheduledFor: at("10:00"),
  recordingStartedAt: Option.none(),
  recordingEndedAt: Option.none(),
  endedAt: Option.none(),
  createdAt: at("09:59"),
};

const ana = UserId.make("user-ana");

const arm = BotSessionMessage.cases.Arm.make({ botSessionId });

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
}

interface World {
  readonly postgres: Ref.Ref<BotSessionRecord>;
  readonly postgresUp: Ref.Ref<boolean>;
  readonly memory: Ref.Ref<Option.Option<DriverMemory>>;
  readonly alarm: Ref.Ref<Option.Option<DateTime.Utc>>;
  readonly running: Ref.Ref<boolean>;
  readonly publishFails: Ref.Ref<boolean>;
  readonly log: Ref.Ref<ReadonlyArray<string>>;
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
        });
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
      log: yield* Ref.make<ReadonlyArray<string>>([]),
    };

    const host = Layer.succeed(BotSessionHost, {
      loadMemory: Ref.get(world.memory),
      saveMemory: (memory) => Ref.set(world.memory, Option.some(memory)),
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
          : Effect.andThen(record(world, `start:${launch.attempt}`), Ref.set(world.running, true)),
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

    const driver = yield* BotSessionDriver.pipe(
      Effect.provide(
        BotSessionDriver.layer.pipe(
          Layer.provide(Layer.mergeAll(store, host, runner, archive, publisher)),
        ),
      ),
    );

    return { world, driver };
  });

const atTime = (time: string) => TestClock.setTime(DateTime.toEpochMillis(at(time)));

const memoryOf = (world: World) => Effect.map(Ref.get(world.memory), Option.getOrThrow);

describe("BotSessionDriver.receive", () => {
  it.effect("starts the first Bot only after the start is committed", () =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const { world, driver } = yield* makeWorld({});

      yield* driver.receive(arm);

      assert.deepStrictEqual(yield* Ref.get(world.log), ["commit:starting:bot_started", "start:1"]);
      assert.strictEqual((yield* memoryOf(world)).attempt, 1);
      assert.strictEqual(iso(Option.getOrThrow(yield* Ref.get(world.alarm))), iso(at("10:00:15")));
    }),
  );

  it.effect("starts one Bot however often it is armed", () =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const { world, driver } = yield* makeWorld({});

      yield* driver.receive(arm);
      yield* driver.receive(arm);

      assert.deepStrictEqual(yield* Ref.get(world.log), ["commit:starting:bot_started", "start:1"]);
    }),
  );

  it.effect("waits for the scheduled time when armed early", () =>
    Effect.gen(function* () {
      yield* atTime("09:40");
      const { world, driver } = yield* makeWorld({});

      yield* driver.receive(arm);

      assert.deepStrictEqual(yield* Ref.get(world.log), []);
      assert.strictEqual(iso(Option.getOrThrow(yield* Ref.get(world.alarm))), iso(at("10:00")));
    }),
  );

  it.effect("keeps taking heartbeats while Postgres is down", () =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const { world, driver } = yield* makeWorld({});

      yield* driver.receive(arm);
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

      yield* driver.receive(arm);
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

      const error = yield* Effect.flip(driver.receive(arm));

      assert.strictEqual(error._tag, "BotSessionUnavailableError");
      assert.deepStrictEqual(yield* Ref.get(world.log), []);
    }),
  );

  it.effect("tries a Bot that failed to start again as a lost container", () =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const { world, driver } = yield* makeWorld({ startFails: true });

      yield* driver.receive(arm);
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
      yield* driver.receive(arm);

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

      yield* driver.receive(arm);
      yield* driver.receive(
        BotSessionMessage.cases.TranscriptionFinished.make({
          botSessionId,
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

      yield* driver.receive(BotSessionMessage.cases.Cancel.make({ botSessionId, by: ana }));

      assert.deepStrictEqual(yield* Ref.get(world.log), [
        "commit:cancelled:cancelled_by_owner",
        "stop",
      ]);
    }),
  );

  it.effect("ignores a wake it cannot place when it has no memory", () =>
    Effect.gen(function* () {
      yield* atTime("10:30");
      const { world, driver } = yield* makeWorld({ running: true });

      yield* driver.receive(wake);

      assert.deepStrictEqual(yield* Ref.get(world.log), []);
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

describe("BotSessionDriver.acceptRecordingPart", () => {
  const started = (attempt: number) =>
    Effect.gen(function* () {
      yield* atTime("10:00");
      const setup = yield* makeWorld({});

      yield* setup.driver.receive(arm);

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

      yield* driver.receive(BotSessionMessage.cases.Cancel.make({ botSessionId, by: ana }));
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

      yield* driver.receive(arm);
      const error = yield* Effect.flip(driver.acceptRecordingPart(chunk(1, 0)));

      assert.strictEqual(error._tag, "BotSessionUnavailableError");
    }),
  );
});

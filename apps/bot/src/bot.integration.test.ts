// @effect-diagnostics unstableApiUsage:off -- the test runs docker and the report receiver through effect/process, which tsconfig.base.json does not list in allowedUnstableApis yet.
import { NodeServices } from "@effect/platform-node";
import { assert, layer } from "@effect/vitest";
import {
  BotReport,
  BotReportEnvelope,
  SpeakerTurn,
} from "@meeting-assistant/domain/meetings/bot-protocol";
import {
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Path,
  Predicate,
  Queue,
  Random,
  Ref,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const IMAGE = "meeting-assistant-bot:dev";

const BOT_SESSION_ID = "0b7d5c3e-4a8e-4c1e-9d55-6f1b2a3c4d5e";

const CHUNK_SECONDS = 10;

const REFUSED_FIRST_REQUESTS = 2;

const AUDIBLE_DB = -40;

const MEETING_ENDS_AFTER_SECONDS = 15;

const DENIED_AFTER_SECONDS = 3;

const ReceiverEvent = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("listening"), port: Schema.Int }),
  Schema.Struct({ kind: Schema.Literal("refused"), url: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("stale"), url: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("report"), ...BotReportEnvelope.fields }),
  Schema.Struct({
    kind: Schema.Literal("chunk"),
    attempt: Schema.Int,
    seq: Schema.Int,
    file: Schema.String,
    bytes: Schema.Int,
    startedAt: Schema.DateTimeUtcFromString,
    durationMs: Schema.Int,
  }),
  Schema.Struct({
    kind: Schema.Literal("speakers"),
    attempt: Schema.Int,
    seq: Schema.Int,
    turns: Schema.Array(SpeakerTurn),
  }),
]);

type ReceiverEvent = typeof ReceiverEvent.Type;

const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(ReceiverEvent));

const BotLogLine = Schema.Struct({ level: Schema.String, message: Schema.Unknown });

const decodeLogLine = Schema.decodeUnknownEffect(Schema.fromJsonString(BotLogLine));

interface RunOptions {
  readonly fakeMeetingUrl: string;
  readonly staleChunksFrom?: number;
}

const botDirectory = Effect.map(Path.Path, (path) => path.resolve(import.meta.dirname, ".."));

const ImageBuilt = Layer.effectDiscard(
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const exitCode = yield* spawner.exitCode(
      ChildProcess.make("docker", ["build", "--tag", IMAGE, yield* botDirectory], {
        stdout: "inherit",
        stderr: "inherit",
      }),
    );

    assert.strictEqual(exitCode, 0, "docker build failed");
  }),
).pipe(Layer.provideMerge(NodeServices.layer));

const startReceiver = (out: string, staleChunksFrom: number | undefined) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const log = yield* Ref.make<ReadonlyArray<ReceiverEvent>>([]);
    const arrivals = yield* Queue.unbounded<ReceiverEvent>();

    const receiver = yield* spawner.spawn(
      ChildProcess.make(
        "node",
        [
          "scripts/report-receiver.mjs",
          "--port",
          "0",
          "--out",
          out,
          "--unavailable",
          String(REFUSED_FIRST_REQUESTS),
          ...(staleChunksFrom === undefined
            ? []
            : ["--stale-chunks-from", String(staleChunksFrom)]),
        ],
        { cwd: yield* botDirectory, stderr: "inherit" },
      ),
    );

    yield* receiver.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.mapEffect((line) => decodeEvent(line)),
      Stream.runForEach((event) =>
        Ref.update(log, (events) => [...events, event]).pipe(
          Effect.andThen(Queue.offer(arrivals, event)),
        ),
      ),
      Effect.forkScoped,
    );

    const waitFor = <A extends ReceiverEvent>(found: (event: ReceiverEvent) => event is A) =>
      Stream.fromQueue(arrivals).pipe(
        Stream.filter(found),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
      );

    return { log, waitFor };
  });

const isKind =
  <K extends ReceiverEvent["kind"]>(kind: K) =>
  (event: ReceiverEvent): event is Extract<ReceiverEvent, { kind: K }> =>
    event.kind === kind;

const isChunk =
  (seq: number) =>
  (event: ReceiverEvent): event is Extract<ReceiverEvent, { kind: "chunk" }> =>
    isKind("chunk")(event) && event.seq === seq;

const isLeft = (event: ReceiverEvent): event is Extract<ReceiverEvent, { kind: "report" }> =>
  isKind("report")(event) && Predicate.isTagged(event.report, "Left");

const isNotAdmitted = (event: ReceiverEvent): event is Extract<ReceiverEvent, { kind: "report" }> =>
  isKind("report")(event) && Predicate.isTagged(event.report, "NotAdmitted");

const MEAN_VOLUME = /^(?<file>\S+) mean_volume: (?<db>-?\d+(?:\.\d+)?) dB$/gmu;

const measureVolumes = (out: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const output = yield* spawner.string(
      ChildProcess.make("docker", [
        "run",
        "--rm",
        "--entrypoint",
        "bash",
        "--volume",
        `${out}:/in:ro`,
        IMAGE,
        "-c",
        'for f in /in/attempt-1/chunks/*.ogg; do echo "$(basename "$f") $(ffmpeg -hide_banner -nostdin -i "$f" -af volumedetect -f null - 2>&1 | grep -o "mean_volume: .* dB")"; done',
      ]),
      { includeStderr: true },
    );

    return Array.from(output.matchAll(MEAN_VOLUME), (match) => ({
      file: match.groups?.["file"] ?? "",
      db: Number(match.groups?.["db"]),
    }));
  });

const runBot = ({ fakeMeetingUrl, staleChunksFrom }: RunOptions) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const out = yield* fs.makeTempDirectoryScoped({ prefix: "bot-it-" });
    const receiver = yield* startReceiver(out, staleChunksFrom);
    const logs = yield* Ref.make<ReadonlyArray<typeof BotLogLine.Type>>([]);
    const { port } = yield* receiver.waitFor(isKind("listening"));
    const name = `meeting-assistant-bot-it-${yield* Random.nextIntBetween(1000, 9999)}`;
    const now = yield* DateTime.now;
    const later = (minutes: number) => DateTime.formatIso(DateTime.add(now, { minutes }));

    yield* Effect.addFinalizer(() =>
      spawner.exitCode(ChildProcess.make("docker", ["rm", "--force", name])).pipe(Effect.ignore),
    );

    const bot = yield* spawner.spawn(
      ChildProcess.make(
        "docker",
        [
          "run",
          "--rm",
          "--name",
          name,
          "--add-host=host.docker.internal:host-gateway",
          "--volume",
          `${path.join(yield* botDirectory, "test")}:/fake:ro`,
          "--env",
          `BOT_FAKE_MEETING_URL=${fakeMeetingUrl}`,
          "--env",
          "BOT_PROTOCOL=1",
          "--env",
          `BOT_SESSION_ID=${BOT_SESSION_ID}`,
          "--env",
          "BOT_ATTEMPT=1",
          "--env",
          "MEETING_LINK=https://meet.google.com/abc-defg-hij",
          "--env",
          "NOTETAKER_NAME=Test Notetaker",
          "--env",
          "CHAT_MESSAGE=Recording a transcript for Alice Example",
          "--env",
          `LOBBY_DEADLINE=${later(10)}`,
          "--env",
          "ALONE_LIMIT_SECONDS=120",
          "--env",
          `RECORD_UNTIL=${later(60)}`,
          "--env",
          `CHUNK_SECONDS=${CHUNK_SECONDS}`,
          "--env",
          `REPORT_ORIGIN=http://host.docker.internal:${port}`,
          IMAGE,
        ],
        { stderr: "inherit" },
      ),
    );

    yield* bot.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach((line) =>
        decodeLogLine(line).pipe(
          Effect.flatMap((logLine) => Ref.update(logs, (lines) => [...lines, logLine])),
          Effect.ignore,
        ),
      ),
      Effect.forkScoped,
    );

    return { bot, name, out, receiver, logs };
  });

layer(ImageBuilt, { excludeTestServices: true })("the Bot image in the fake meeting", (it) => {
  it.effect("joins, records, reports and leaves on SIGTERM", () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const { bot, name, out, receiver } = yield* runBot({
        fakeMeetingUrl: "file:///fake/fake-meeting.html",
      });

      yield* receiver.waitFor(isChunk(1));

      const stopped = yield* spawner.exitCode(
        ChildProcess.make("docker", ["kill", "--signal", "TERM", name]),
      );

      assert.strictEqual(stopped, 0, "docker kill failed");
      assert.strictEqual(yield* bot.exitCode, 0, "the Bot did not exit cleanly after SIGTERM");

      const left = yield* receiver.waitFor(isLeft);
      assert.deepStrictEqual(left.report, BotReport.cases.Left.make({ reason: "stop_signal" }));

      const events = yield* Ref.get(receiver.log);
      const refused = events.filter(isKind("refused"));
      const reports = events.filter(isKind("report"));
      const chunks = events.filter(isKind("chunk"));
      const speakers = events.filter(isKind("speakers"));

      assert.strictEqual(refused.length, REFUSED_FIRST_REQUESTS);

      const delivered = reports.map(({ seq, report }) => ({ seq, tag: report._tag }));
      assert.deepStrictEqual(
        delivered.map(({ seq }) => seq),
        delivered.map((_, index) => index),
        "every report arrives once, in order",
      );
      const tags = delivered.map(({ tag }) => tag);
      yield* Effect.logInfo("Reports delivered", { tags });
      assert.deepStrictEqual(
        tags.filter((tag) => tag !== "Heartbeat"),
        ["Ready", "Joining", "InLobby", "Admitted", "Left"],
      );
      assert.isTrue(tags.includes("Heartbeat"), `a Heartbeat, got ${tags.join(", ")}`);

      assert.deepStrictEqual(
        chunks.map(({ seq }) => seq),
        chunks.map((_, index) => index),
      );
      assert.isAtLeast(chunks.length, 3, "two full chunks and the one closed on SIGTERM");
      assert.isTrue(chunks.every(({ durationMs, bytes }) => durationMs > 0 && bytes > 0));

      const speaking = new Set(
        speakers.flatMap(({ turns }) =>
          turns.flatMap(({ speaker, speaking }) => (speaking ? [speaker] : [])),
        ),
      );

      yield* Effect.logInfo("Speaker Timeline parts", {
        parts: speakers.map(({ seq, turns }) => ({ seq, turns: turns.length })),
        speaking: [...speaking],
      });
      assert.isTrue(speaking.has("Alice Example"), "Alice Example in the Speaker Timeline");
      assert.isTrue(speaking.has("Bob Example"), "Bob Example in the Speaker Timeline");

      const volumes = yield* measureVolumes(out);
      yield* Effect.logInfo("Audio Chunk volumes", { volumes });
      assert.strictEqual(volumes.length, chunks.length);
      assert.isTrue(
        volumes.some(({ db }) => db > AUDIBLE_DB),
        `an Audio Chunk above ${AUDIBLE_DB} dB, got ${JSON.stringify(volumes)}`,
      );
    }),
  );

  it.effect("leaves on its own when the meeting ends", () =>
    Effect.gen(function* () {
      const { bot, receiver } = yield* runBot({
        fakeMeetingUrl: `file:///fake/fake-meeting.html?end=${MEETING_ENDS_AFTER_SECONDS}`,
      });

      assert.strictEqual(
        yield* bot.exitCode,
        0,
        "the Bot did not exit cleanly after the meeting ended",
      );

      const left = yield* receiver.waitFor(isLeft);
      assert.deepStrictEqual(left.report, BotReport.cases.Left.make({ reason: "meeting_ended" }));
    }),
  );

  it.effect("reports a denial when someone in the meeting refuses it", () =>
    Effect.gen(function* () {
      const { bot, receiver } = yield* runBot({
        fakeMeetingUrl: `file:///fake/fake-meeting.html?deny=${DENIED_AFTER_SECONDS}`,
      });

      assert.strictEqual(yield* bot.exitCode, 0, "the Bot did not exit cleanly after the denial");

      const notAdmitted = yield* receiver.waitFor(isNotAdmitted);
      assert.deepStrictEqual(
        notAdmitted.report,
        BotReport.cases.NotAdmitted.make({ reason: "denied" }),
      );
    }),
  );

  it.effect("logs no error when the last Audio Chunk is refused after it was stopped", () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const { bot, name, receiver, logs } = yield* runBot({
        fakeMeetingUrl: "file:///fake/fake-meeting.html",
        staleChunksFrom: 2,
      });

      yield* receiver.waitFor(isChunk(1));
      yield* spawner.exitCode(ChildProcess.make("docker", ["kill", "--signal", "TERM", name]));

      assert.strictEqual(yield* bot.exitCode, 0, "the Bot did not exit cleanly after SIGTERM");

      const events = yield* Ref.get(receiver.log);
      const errors = (yield* Ref.get(logs)).filter(({ level }) => level === "ERROR");

      assert.isAtLeast(
        events.filter(isKind("stale")).length,
        1,
        "the last Audio Chunk was refused",
      );
      assert.deepStrictEqual(errors, []);
    }),
  );
});

import { CloudflareHyperdrive } from "@alchemy.run/better-auth/CloudflareHyperdrive";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as SQL from "@alchemy.run/sql/Postgres";
import { ApiHandler, AuthLayer } from "@meeting-assistant/api/app";
import { Auth } from "@meeting-assistant/auth";
import { layerWorkerLoader } from "@meeting-assistant/capability/code-mode";
import type { WorkerLoaderBinding } from "@meeting-assistant/capability/code-mode";
import {
  DurableObjectMailbox,
  R2RecordingArchive,
  R2SpeechToTextArchive,
} from "@meeting-assistant/cloudflare";
import { MeetingsService, RecordingStopped } from "@meeting-assistant/core/meetings";
import { TranscriptionService } from "@meeting-assistant/core/transcripts";
import { MeetingRepositoryLayer, TranscriptRepositoryLayer } from "@meeting-assistant/database";
import { FakeSpeechToText } from "@meeting-assistant/speech-to-text";
import * as Http from "alchemy/Http";
import { Config, Duration, Effect, Layer, Schema, Stream } from "effect";

import { BotSessionObject, BotSessionObjectLayer } from "./bot-session.durable-object.ts";
import { Database } from "./database.ts";
import { RecordingStoppedDeadLetters, RecordingStoppedQueue } from "./recording-stopped.queue.ts";
import { RecordingsBucket } from "./recordings.bucket.ts";

const CODE_SANDBOX = "CODE_SANDBOX";

const WAKE_OVERDUE_CRON = "* * * * *";

const SpeechToTextLayer = Layer.unwrap(
  Effect.map(
    Config.Literals(["fake"], "SPEECH_TO_TEXT").pipe(Config.withDefault("fake")),
    (provider) => ({ fake: FakeSpeechToText.layer })[provider],
  ),
);

const transcribeStoppedRecording = (body: typeof RecordingStopped.Encoded) =>
  Effect.gen(function* () {
    const { botSessionId } = yield* Schema.decodeEffect(RecordingStopped)(body);
    const transcription = yield* TranscriptionService;

    yield* transcription.transcribe(botSessionId);
  });

const WorkerAuthLayer = Layer.unwrap(
  Effect.map(Database, (connection) => AuthLayer(Auth.layer, CloudflareHyperdrive(connection))),
);

export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  Effect.map(Config.Port("DEV_API_PORT").pipe(Config.withDefault(1337)), (port) => ({
    main: import.meta.url,
    compatibility: { flags: ["nodejs_compat"] },
    assets: {
      directory: "../web/dist",
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*", "/.well-known/*"],
    },
    dev: { port, strictPort: true },
  })),
  Effect.gen(function* () {
    const hyperdrive = yield* Cloudflare.Hyperdrive.Connect(Database);
    const botSessions = yield* BotSessionObject;
    const recordings = yield* Cloudflare.R2.ReadWriteBucket(RecordingsBucket);
    const recordingStopped = yield* RecordingStoppedQueue;
    const deadLetterQueue = yield* RecordingStoppedDeadLetters;

    yield* Cloudflare.WorkerLoader(CODE_SANDBOX);

    const environment = yield* Cloudflare.WorkerEnvironment;

    // SAFETY: `Cloudflare.WorkerLoader(CODE_SANDBOX)` above declares this binding; Alchemy types the Worker environment as a dictionary it fills in at runtime.
    const { [CODE_SANDBOX]: loader } = environment as Readonly<
      Record<typeof CODE_SANDBOX, WorkerLoaderBinding>
    >;

    const layerInfrastructure = Layer.mergeAll(
      SQL.PostgresLayer({ url: hyperdrive.connectionString }),
      DurableObjectMailbox.layer(botSessions),
      R2RecordingArchive.layer(recordings),
    );

    const layerMeetings = MeetingsService.layer.pipe(
      Layer.provide(MeetingRepositoryLayer),
      Layer.provide(layerInfrastructure),
    );

    const layerTranscription = TranscriptionService.layer.pipe(
      Layer.provide(layerMeetings),
      Layer.provide(TranscriptRepositoryLayer),
      Layer.provide(SpeechToTextLayer),
      Layer.provide(R2SpeechToTextArchive.layer(recordings)),
      Layer.provide(layerInfrastructure),
    );

    yield* Cloudflare.Queues.consumeQueueMessages<typeof RecordingStopped.Encoded>(
      recordingStopped,
      {
        batchSize: 1,
        maxConcurrency: 2,
        maxRetries: 3,
        retryDelay: Duration.minutes(1),
        deadLetterQueue,
      },
      (messages) =>
        Stream.runForEach(messages, (message) =>
          transcribeStoppedRecording(message.body).pipe(Effect.provide(layerTranscription)),
        ),
    );

    yield* Cloudflare.Workers.cron(WAKE_OVERDUE_CRON, () =>
      MeetingsService.use((meetings) => meetings.wakeOverdue).pipe(
        Effect.tap((woken) => Effect.logInfo("Overdue Bot Sessions woken", { woken })),
        Effect.provide(layerMeetings),
      ),
    );

    return yield* ApiHandler(layerInfrastructure).pipe(
      Effect.provide(Layer.mergeAll(layerWorkerLoader(loader), Http.Platform)),
    );
  }).pipe(
    Effect.provide(
      BotSessionObjectLayer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            WorkerAuthLayer.pipe(Layer.provideMerge(Cloudflare.Hyperdrive.ConnectBinding)),
            Cloudflare.R2.ReadWriteBucketBinding,
            Cloudflare.Queues.WriteQueueBinding,
            Cloudflare.Queues.EventSourceLive,
            Cloudflare.Workers.CronEventSourceLive,
          ),
        ),
      ),
    ),
  ),
) {}

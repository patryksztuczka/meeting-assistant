import { CloudflareHyperdrive } from "@alchemy.run/better-auth/CloudflareHyperdrive";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as SQL from "@alchemy.run/sql/Postgres";
import {
  ApiHandler,
  AuthLayer,
  MicrosoftLayer,
  OrganizationLayer,
  SyncServicesLayer,
} from "@meeting-assistant/api/app";
import { SyncJob, handleRecordingStopped, handleSyncJob } from "@meeting-assistant/api/queues";
import { Auth } from "@meeting-assistant/auth";
import { layerWorkerLoader } from "@meeting-assistant/capability/code-mode";
import type { WorkerLoaderBinding } from "@meeting-assistant/capability/code-mode";
import {
  DurableObjectMailbox,
  QueueSyncJobs,
  R2RecordingArchive,
  R2SpeechToTextArchive,
  WebCrypto,
  settleEach,
} from "@meeting-assistant/cloudflare";
import { CalendarSyncService } from "@meeting-assistant/core/calendar";
import { MeetingsService, RecordingStopped } from "@meeting-assistant/core/meetings";
import {
  ConnectionService,
  UserAccounts,
  UserAccountsUnavailableError,
} from "@meeting-assistant/core/organization";
import { TranscriptionService } from "@meeting-assistant/core/transcripts";
import { TranscriptRepositoryLayer } from "@meeting-assistant/database";
import { FakeSpeechToText } from "@meeting-assistant/speech-to-text";
import * as Http from "alchemy/Http";
import { Config, Duration, Effect, Layer, Stream } from "effect";

import { BotSessionObject, BotSessionObjectLayer } from "./bot-session.durable-object.ts";
import { Database } from "./database.ts";
import { RecordingStoppedDeadLetters, RecordingStoppedQueue } from "./recording-stopped.queue.ts";
import { RecordingsBucket } from "./recordings.bucket.ts";
import { SyncJobsDeadLetters, SyncJobsQueue } from "./sync-jobs.queue.ts";

const CODE_SANDBOX = "CODE_SANDBOX";

const WAKE_OVERDUE_CRON = "* * * * *";

const NEAR_RECONCILIATION_CRON = "*/5 * * * *";

const FAR_RECONCILIATION_CRON = "7 * * * *";

const DIRECTORY_SYNC_CRON = "23 3 * * *";

const SYNC_JOB_CONCURRENCY = 4;

const UserAccountsUnavailableLayer = Layer.succeed(UserAccounts, {
  ensureMicrosoftUser: () =>
    Effect.fail(
      new UserAccountsUnavailableError({
        cause: "No UserAccounts adapter is wired yet, so Directory sync cannot create Users",
      }),
    ),
});

const logCronFailure = (cron: string) =>
  Effect.catchCause((cause) => Effect.logError("Cron run failed", { cron, cause }));

const SpeechToTextLayer = Layer.unwrap(
  Effect.map(
    Config.Literals(["fake"], "SPEECH_TO_TEXT").pipe(Config.withDefault("fake")),
    (provider) => ({ fake: FakeSpeechToText.layer })[provider],
  ),
);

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
    const syncJobs = yield* SyncJobsQueue;
    const syncJobsDeadLetters = yield* SyncJobsDeadLetters;
    const syncJobsProducer = yield* Cloudflare.Queues.WriteQueue(syncJobs);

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
      QueueSyncJobs.layer(syncJobsProducer),
      WebCrypto.layer,
      MicrosoftLayer,
      UserAccountsUnavailableLayer,
    );

    const layerServices = SyncServicesLayer.pipe(
      Layer.provideMerge(OrganizationLayer),
      Layer.provide(layerInfrastructure),
    );

    const layerTranscription = TranscriptionService.layer.pipe(
      Layer.provide(layerServices),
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
          handleRecordingStopped(message.body).pipe(Effect.provide(layerTranscription)),
        ),
    );

    yield* Cloudflare.Queues.consumeQueueMessages<typeof SyncJob.Encoded>(
      syncJobs,
      {
        batchSize: 10,
        maxConcurrency: 4,
        maxRetries: 5,
        retryDelay: Duration.seconds(30),
        deadLetterQueue: syncJobsDeadLetters,
      },
      (messages) =>
        settleEach(messages, SYNC_JOB_CONCURRENCY, handleSyncJob).pipe(
          Effect.provide(layerServices),
        ),
    );

    yield* Cloudflare.Workers.cron(WAKE_OVERDUE_CRON, () =>
      MeetingsService.use((meetings) => meetings.wakeOverdue).pipe(
        Effect.tap((woken) => Effect.logInfo("Overdue Bot Sessions woken", { woken })),
        Effect.provide(layerServices),
        logCronFailure(WAKE_OVERDUE_CRON),
      ),
    );

    yield* Cloudflare.Workers.cron(NEAR_RECONCILIATION_CRON, () =>
      Effect.gen(function* () {
        const queued = yield* CalendarSyncService.use((sync) => sync.schedule("near"));
        const replanned = yield* MeetingsService.use((meetings) => meetings.syncStale);

        yield* Effect.logInfo("Near Reconciliation queued and stale Meetings replanned", {
          queued,
          replanned,
        });
      }).pipe(Effect.provide(layerServices), logCronFailure(NEAR_RECONCILIATION_CRON)),
    );

    yield* Cloudflare.Workers.cron(FAR_RECONCILIATION_CRON, () =>
      CalendarSyncService.use((sync) => sync.schedule("far")).pipe(
        Effect.tap((queued) =>
          Effect.logInfo("Far Reconciliation and subscription upkeep queued", { queued }),
        ),
        Effect.provide(layerServices),
        logCronFailure(FAR_RECONCILIATION_CRON),
      ),
    );

    yield* Cloudflare.Workers.cron(DIRECTORY_SYNC_CRON, () =>
      ConnectionService.use((connections) => connections.requestDirectorySync).pipe(
        Effect.provide(layerServices),
        logCronFailure(DIRECTORY_SYNC_CRON),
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

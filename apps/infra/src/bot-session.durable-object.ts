import * as Cloudflare from "@alchemy.run/cloudflare";
import * as SQL from "@alchemy.run/sql/Postgres";
import { MeetingsLayer, MicrosoftLayer, OrganizationLayer } from "@meeting-assistant/api/app";
import {
  CloudflareBotRunner,
  DurableObjectHost,
  DurableObjectMailbox,
  MailboxMessage,
  QueueRecordingStoppedPublisher,
  QueueSyncJobs,
  R2RecordingArchive,
  WebCrypto,
  botSessionHttp,
} from "@meeting-assistant/cloudflare";
import type { BotSessionObjectRpc, EncodedMailboxMessage } from "@meeting-assistant/cloudflare";
import {
  BotSessionDriver,
  BotSessionMessage,
  MeetingsService,
  PreJoinCheck,
} from "@meeting-assistant/core/meetings";
import { MeetingRepositoryLayer } from "@meeting-assistant/database";
import { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { RuntimeContext } from "alchemy";
import {
  Clock,
  Config,
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
  Scope,
} from "effect";
import type { HttpServerRequest, HttpServerResponse } from "effect/http";

import { BotContainer } from "./bot.container.ts";
import { Database } from "./database.ts";
import { RecordingStoppedQueue } from "./recording-stopped.queue.ts";
import { RecordingsBucket } from "./recordings.bucket.ts";
import { SyncJobsQueue } from "./sync-jobs.queue.ts";

const NAMESPACE = "BotSessionObject";

const RETRY_ALARM_AFTER = Duration.seconds(15);

type SelfFetcher = Parameters<typeof Cloudflare.fromCloudflareFetcher>[0];

interface SelfNamespace {
  readonly get: (id: Cloudflare.DurableObjectId) => SelfFetcher;
}

export interface BotSessionObjectApi extends BotSessionObjectRpc {
  readonly alarm: () => Effect.Effect<void>;
  readonly fetch: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    HttpServerRequest.HttpServerRequest
  >;
}

export class BotSessionObject extends Cloudflare.DurableObject<
  BotSessionObject,
  BotSessionObjectApi
>()(NAMESPACE) {}

const FakeMeetingUrl = Config.option(Config.String("BOT_FAKE_MEETING_URL"));

const bindings = Effect.gen(function* () {
  const hyperdrive = yield* Cloudflare.Hyperdrive.Connect(Database);

  return {
    container: yield* BotContainer,
    state: yield* Cloudflare.DurableObjectState,
    environment: yield* Cloudflare.WorkerEnvironment,
    database: SQL.PostgresLayer({ url: hyperdrive.connectionString }),
    recordings: yield* Cloudflare.R2.ReadWriteBucket(RecordingsBucket),
    recordingStopped: yield* Cloudflare.Queues.WriteQueue(yield* RecordingStoppedQueue),
    syncJobs: yield* Cloudflare.Queues.WriteQueue(yield* SyncJobsQueue),
    // SAFETY: Alchemy provides this class's own namespace as DurableObjectScope, and every object in it serves BotSessionObjectApi.
    botSessions:
      (yield* Cloudflare.DurableObjectScope) as Cloudflare.DurableObject<BotSessionObjectApi>,
    fakeMeetingUrl: yield* FakeMeetingUrl.pipe(Effect.orDie),
  };
});

type Bindings = Effect.Success<typeof bindings>;

const instance = ({
  container,
  state,
  environment,
  database,
  recordings,
  recordingStopped,
  syncJobs,
  botSessions,
  fakeMeetingUrl,
}: Bindings) =>
  Effect.gen(function* () {
    const botSessionId = yield* Schema.decodeUnknownEffect(BotSessionId)(state.id.name).pipe(
      Effect.orDie,
    );

    // SAFETY: BotSessionObject.make declares the `BotSessionObject` namespace binding on its Worker; Alchemy types the Worker environment as a dictionary it fills in at runtime.
    const { [NAMESPACE]: namespace } = environment as Readonly<
      Record<typeof NAMESPACE, SelfNamespace>
    >;

    const wakeNow = Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) => state.storage.setAlarm(now)),
      Effect.provide(RuntimeContext.phantom),
    );

    const layerInfrastructure = Layer.mergeAll(
      DurableObjectHost.layer({ botSessionId, storage: state.storage }),
      CloudflareBotRunner.layer({
        botSessionId,
        container,
        reports: Cloudflare.fromCloudflareFetcher(namespace.get(state.id)),
        imageEnv: Option.match(fakeMeetingUrl, {
          onNone: () => ({}),
          onSome: (url) => ({ BOT_FAKE_MEETING_URL: url }),
        }),
        onExit: wakeNow,
      }),
      R2RecordingArchive.layer(recordings),
      QueueRecordingStoppedPublisher.layer(recordingStopped),
      MeetingRepositoryLayer.pipe(Layer.provide(database)),
    );

    const layerPreJoinCheck = Layer.effect(
      PreJoinCheck,
      Effect.gen(function* () {
        const meetings = yield* MeetingsService;

        return PreJoinCheck.of({ check: meetings.checkBeforeJoin });
      }),
    ).pipe(
      Layer.provide(MeetingsLayer),
      Layer.provide(OrganizationLayer),
      Layer.provide(
        Layer.mergeAll(
          database,
          DurableObjectMailbox.layer(botSessions),
          R2RecordingArchive.layer(recordings),
          QueueSyncJobs.layer(syncJobs),
          WebCrypto.layer,
          MicrosoftLayer,
        ),
      ),
    );

    const instanceScope = yield* Scope.make();

    const services = yield* Layer.buildWithScope(
      BotSessionDriver.layer.pipe(
        Layer.provide(layerInfrastructure),
        Layer.provide(layerPreJoinCheck),
      ),
      instanceScope,
    ).pipe(Effect.orDie);

    const driver = Context.get(services, BotSessionDriver);

    const retrySoon = DateTime.now.pipe(
      Effect.flatMap((now) =>
        state.storage.setAlarm(
          DateTime.toEpochMillis(DateTime.addDuration(now, RETRY_ALARM_AFTER)),
        ),
      ),
      Effect.provide(RuntimeContext.phantom),
    );

    const api: BotSessionObjectApi = {
      deliver: (message: EncodedMailboxMessage) =>
        Schema.decodeEffect(MailboxMessage)(message).pipe(
          Effect.orDie,
          Effect.flatMap(driver.receive),
        ),
      alarm: () =>
        driver.receive(BotSessionMessage.cases.Wake.make({})).pipe(
          Effect.asVoid,
          Effect.catchTag("BotSessionUnavailableError", (error) =>
            Effect.logWarning("Bot Session not driven; waking again soon", error).pipe(
              Effect.andThen(retrySoon),
            ),
          ),
        ),
      fetch: botSessionHttp(driver),
    };

    return api;
  });

export const BotSessionObjectLayer = BotSessionObject.make(Effect.map(bindings, instance));

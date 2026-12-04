import type { Fetcher } from "@alchemy.run/cloudflare";
import type { ContainerClient } from "@alchemy.run/cloudflare/Containers";
import { BotRunner, BotStartError } from "@meeting-assistant/core/meetings";
import { BOT_REPORT_HOST, BotLaunch } from "@meeting-assistant/domain/meetings/bot-protocol";
import type { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { RuntimeContext } from "alchemy";
import { Duration, Effect, Layer, Ref, Schema } from "effect";

const INSTANCE = "standard-2";

const INACTIVITY_TIMEOUT = Duration.minutes(2);

const SIGTERM = 15;

export interface CloudflareBotRunnerOptions {
  readonly botSessionId: BotSessionId;
  readonly container: ContainerClient;
  readonly reports: Fetcher;
  readonly imageEnv: Readonly<Record<string, string>>;
  readonly onExit: Effect.Effect<void>;
}

const layer = ({
  botSessionId,
  container,
  reports,
  imageEnv,
  onExit,
}: CloudflareBotRunnerOptions) =>
  Layer.effect(
    BotRunner,
    Effect.gen(function* () {
      const instanceScope = yield* Effect.scope;
      const attached = yield* Ref.make(false);

      const watchExit = container.monitor().pipe(
        Effect.catch((error) => Effect.logWarning("Bot container ended with an error", error)),
        Effect.andThen(Ref.set(attached, false)),
        Effect.andThen(onExit),
      );

      const attach = Effect.gen(function* () {
        yield* container.interceptOutboundHttp(BOT_REPORT_HOST, reports);
        yield* container.setInactivityTimeout(Duration.toMillis(INACTIVITY_TIMEOUT));
        yield* Effect.forkIn(watchExit, instanceScope);
        yield* Ref.set(attached, true);
      });

      const observe = Effect.gen(function* () {
        const running = yield* container.running.pipe(Effect.orDie);

        if (running && !(yield* Ref.get(attached))) {
          yield* attach.pipe(
            Effect.catch((error) =>
              Effect.logWarning(
                "Running Bot not re-attached; trying again on the next wake",
                error,
              ),
            ),
          );
        }

        return { running };
      });

      const start = (launch: BotLaunch) =>
        Effect.gen(function* () {
          const env = yield* Schema.encodeEffect(BotLaunch)(launch);

          yield* container.start({
            env: { ...imageEnv, ...env },
            instance: INSTANCE,
            enableInternet: true,
          });
          yield* attach;
        }).pipe(
          Effect.mapError(
            (cause) => new BotStartError({ botSessionId, attempt: launch.attempt, cause }),
          ),
        );

      const stop = container
        .signal(SIGTERM)
        .pipe(Effect.catch((error) => Effect.logWarning("Bot not asked to leave", error)));

      const kill = container.destroy().pipe(
        Effect.andThen(Ref.set(attached, false)),
        Effect.catch((error) => Effect.logWarning("Bot container not destroyed", error)),
      );

      const provideRuntime = Effect.provide(RuntimeContext.phantom);

      return {
        observe: provideRuntime(observe),
        start: (launch: BotLaunch) => provideRuntime(start(launch)),
        stop: provideRuntime(stop),
        kill: provideRuntime(kill),
      };
    }),
  );

export const CloudflareBotRunner = { layer };

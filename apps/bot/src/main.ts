import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { BotLaunch } from "@meeting-assistant/domain/meetings/bot-protocol";
import {
  Cause,
  Config,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Logger,
  Option,
  Runtime,
  Schema,
} from "effect";
import { FetchHttpClient } from "effect/http";

import { runBot } from "./bot.ts";
import { SessionReporter } from "./session-reporter.ts";

const HEARTBEAT_EVERY = Duration.seconds(10);

const BotImage = Schema.Struct({
  fakeMeetingUrl: Schema.optional(Schema.NonEmptyString),
  botVersion: Schema.optional(Schema.NonEmptyString),
}).pipe(Schema.encodeKeys({ fakeMeetingUrl: "BOT_FAKE_MEETING_URL", botVersion: "BOT_VERSION" }));

const program = Effect.gen(function* () {
  const launch = yield* Config.schema(BotLaunch);
  const image = yield* Config.schema(BotImage);
  const fs = yield* FileSystem.FileSystem;
  const chunkDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "audio-chunks-" });

  yield* runBot({
    launch,
    fakeMeetingUrl: Option.fromUndefinedOr(image.fakeMeetingUrl),
    botVersion: image.botVersion ?? "dev",
    chunkDirectory,
  }).pipe(
    Effect.provide(
      SessionReporter.layer({
        reportOrigin: launch.reportOrigin,
        attempt: launch.attempt,
        heartbeatEvery: HEARTBEAT_EVERY,
      }),
    ),
  );
});

const stopSignalIsClean: Runtime.Teardown = (exit, onExit) =>
  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
    ? onExit(0)
    : Runtime.defaultTeardown(exit, onExit);

program.pipe(
  Effect.scoped,
  Effect.provide(
    Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer, Logger.layer([Logger.consoleJson])),
  ),
  NodeRuntime.runMain({ teardown: stopSignalIsClean }),
);

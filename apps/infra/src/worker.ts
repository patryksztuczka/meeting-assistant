import { CloudflareHyperdrive } from "@alchemy.run/better-auth/CloudflareHyperdrive";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as SQL from "@alchemy.run/sql/Postgres";
import { ApiHandler, AuthLayer } from "@meeting-assistant/api/app";
import { Auth } from "@meeting-assistant/auth";
import { layerWorkerLoader } from "@meeting-assistant/capability/code-mode";
import type { WorkerLoaderBinding } from "@meeting-assistant/capability/code-mode";
import * as Http from "alchemy/Http";
import { Config, Effect, Layer } from "effect";

import { Database } from "./database.ts";

const CODE_SANDBOX = "CODE_SANDBOX";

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

    yield* Cloudflare.WorkerLoader(CODE_SANDBOX);

    const environment = yield* Cloudflare.WorkerEnvironment;

    // SAFETY: `Cloudflare.WorkerLoader(CODE_SANDBOX)` above declares this binding; Alchemy types the Worker environment as a dictionary it fills in at runtime.
    const { [CODE_SANDBOX]: loader } = environment as Readonly<
      Record<typeof CODE_SANDBOX, WorkerLoaderBinding>
    >;

    return yield* ApiHandler(SQL.PostgresLayer({ url: hyperdrive.connectionString })).pipe(
      Effect.provide(Layer.mergeAll(layerWorkerLoader(loader), Http.Platform)),
    );
  }).pipe(
    Effect.provide(WorkerAuthLayer.pipe(Layer.provideMerge(Cloudflare.Hyperdrive.ConnectBinding))),
  ),
) {}

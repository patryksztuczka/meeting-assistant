import type { Database as AuthDatabase } from "@alchemy.run/better-auth/Database";
import { Auth, AuthSettings, HmacTranscriptLinks } from "@meeting-assistant/auth";
import { CalendarService, CalendarSyncService } from "@meeting-assistant/core/calendar";
import { MeetingsService } from "@meeting-assistant/core/meetings";
import {
  ConnectionService,
  DirectorySync,
  OrganizationService,
} from "@meeting-assistant/core/organization";
import { TodosService } from "@meeting-assistant/core/todos";
import { DeletionService, TranscriptsService } from "@meeting-assistant/core/transcripts";
import {
  BotPolicyRepositoryLayer,
  CalendarRepositoryLayer,
  MeetingRepositoryLayer,
  OrganizationRepositoryLayer,
  TodoRepositoryLayer,
  TranscriptRepositoryLayer,
} from "@meeting-assistant/database";
import {
  GraphCalendarSource,
  GraphCalendarSubscriptions,
  GraphDirectory,
  GraphMicrosoftTenant,
  MicrosoftApp,
  MicrosoftNotConfigured,
} from "@meeting-assistant/microsoft-graph";
import { Config, Effect, Layer, Option } from "effect";
import { FetchHttpClient, HttpMiddleware, HttpRouter, HttpServerRequest } from "effect/http";

import { HttpLayer } from "./http/http.layer.ts";
import { McpLayer } from "./mcp/mcp.layer.ts";

const OrganizationSettings = Effect.map(
  Config.option(Config.String("BOOTSTRAP_ADMIN_EMAIL")),
  (bootstrapAdminEmail) => ({ bootstrapAdminEmail }),
);

const RepositoriesLayer = Layer.mergeAll(
  TodoRepositoryLayer,
  MeetingRepositoryLayer,
  TranscriptRepositoryLayer,
  OrganizationRepositoryLayer,
  CalendarRepositoryLayer,
  BotPolicyRepositoryLayer,
);

export const MeetingsLayer = Layer.unwrap(
  Effect.map(OrganizationSettings, (settings) =>
    MeetingsService.layer.pipe(
      Layer.provide(CalendarService.layer(settings)),
      Layer.provide(RepositoriesLayer),
    ),
  ),
);

export const SyncServicesLayer = Layer.unwrap(
  Effect.map(OrganizationSettings, (settings) =>
    Layer.mergeAll(
      ConnectionService.layer(settings),
      DirectorySync.layer(settings),
      CalendarSyncService.layer(settings),
      DeletionService.layer,
    ).pipe(Layer.provideMerge(MeetingsLayer), Layer.provide(RepositoriesLayer)),
  ),
);

const ServicesLayer = Layer.mergeAll(TodosService.layer, TranscriptsService.layer).pipe(
  Layer.provideMerge(SyncServicesLayer),
  Layer.provide(RepositoriesLayer),
);

export const AppLayer = Layer.mergeAll(HttpLayer, McpLayer).pipe(Layer.provide(ServicesLayer));

export const OrganizationLayer = Layer.unwrap(
  Effect.map(OrganizationSettings, OrganizationService.layer),
).pipe(Layer.provide(OrganizationRepositoryLayer));

const GraphLayer = Layer.mergeAll(
  GraphCalendarSource.layer,
  GraphCalendarSubscriptions.layer,
  GraphDirectory.layer,
  GraphMicrosoftTenant.layer,
).pipe(Layer.provide(FetchHttpClient.layer));

export const MicrosoftLayer = Layer.unwrap(
  Effect.gen(function* () {
    const tenantId = yield* Config.option(Config.String("MICROSOFT_TENANT_ID"));

    if (Option.isSome(tenantId)) {
      return GraphLayer.pipe(Layer.provide(MicrosoftApp.layerConfig));
    }

    yield* Effect.logWarning(
      "Microsoft 365 is not configured; calendars and the directory stay unread",
    );

    return MicrosoftNotConfigured.layer(yield* Config.option(Config.URL("AUTH_BASE_URL")));
  }),
);

const isAuthPath = (pathname: string) =>
  pathname === "/api/auth" ||
  pathname.startsWith("/api/auth/") ||
  pathname.startsWith("/.well-known/oauth-") ||
  pathname.startsWith("/.well-known/openid-configuration");

export const AuthLayer = <E, R, DE, DR>(
  auth: Layer.Layer<Auth, E, R>,
  database: Layer.Layer<AuthDatabase, DE, DR>,
) => auth.pipe(Layer.provide(database), Layer.provide(AuthSettings.layerConfig));

export const ApiHandler = <ROut, E, R>(infrastructure: Layer.Layer<ROut, E, R>) =>
  Effect.gen(function* () {
    const auth = yield* Auth;

    const app = yield* HttpRouter.toHttpEffect(
      AppLayer.pipe(
        Layer.provide(OrganizationLayer),
        Layer.provide(infrastructure),
        Layer.provide(HmacTranscriptLinks.layerConfig),
      ),
    );

    return {
      fetch: HttpMiddleware.logger(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const { pathname } = new URL(request.url, "http://localhost");

          return isAuthPath(pathname) ? yield* auth.handle : yield* app;
        }),
      ),
    };
  });

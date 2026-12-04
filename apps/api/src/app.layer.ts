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
import { TranscriptsService } from "@meeting-assistant/core/transcripts";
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
} from "@meeting-assistant/microsoft-graph";
import { Config, Effect, Layer } from "effect";
import { FetchHttpClient, HttpMiddleware, HttpRouter, HttpServerRequest } from "effect/http";

import { HttpLayer } from "./http/http.layer.ts";
import { McpLayer } from "./mcp/mcp.layer.ts";

const OrganizationSettings = Effect.map(
  Config.option(Config.String("BOOTSTRAP_ADMIN_EMAIL")),
  (bootstrapAdminEmail) => ({ bootstrapAdminEmail }),
);

export const ServicesLayer = Layer.unwrap(
  Effect.map(OrganizationSettings, (settings) =>
    Layer.mergeAll(
      TodosService.layer,
      TranscriptsService.layer,
      ConnectionService.layer(settings),
      DirectorySync.layer(settings),
      CalendarSyncService.layer(settings),
    ).pipe(
      Layer.provideMerge(MeetingsService.layer),
      Layer.provideMerge(CalendarService.layer(settings)),
      Layer.provide([
        TodoRepositoryLayer,
        MeetingRepositoryLayer,
        TranscriptRepositoryLayer,
        OrganizationRepositoryLayer,
        CalendarRepositoryLayer,
        BotPolicyRepositoryLayer,
      ]),
    ),
  ),
);

export const AppLayer = Layer.mergeAll(HttpLayer, McpLayer).pipe(Layer.provide(ServicesLayer));

export const OrganizationLayer = Layer.unwrap(
  Effect.map(OrganizationSettings, OrganizationService.layer),
).pipe(Layer.provide(OrganizationRepositoryLayer));

export const MicrosoftGraphLayer = Layer.mergeAll(
  GraphCalendarSource.layer,
  GraphCalendarSubscriptions.layer,
  GraphDirectory.layer,
  GraphMicrosoftTenant.layer,
).pipe(Layer.provide(MicrosoftApp.layerConfig), Layer.provide(FetchHttpClient.layer));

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

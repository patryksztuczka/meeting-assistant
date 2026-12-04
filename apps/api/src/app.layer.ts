import type { Database as AuthDatabase } from "@alchemy.run/better-auth/Database";
import { Auth, HmacTranscriptLinks, SocialSignIn } from "@meeting-assistant/auth";
import { MeetingsService } from "@meeting-assistant/core/meetings";
import { OrganizationService } from "@meeting-assistant/core/organization";
import { TodosService } from "@meeting-assistant/core/todos";
import { TranscriptsService } from "@meeting-assistant/core/transcripts";
import {
  MeetingRepositoryLayer,
  OrganizationRepositoryLayer,
  TodoRepositoryLayer,
  TranscriptRepositoryLayer,
} from "@meeting-assistant/database";
import { MailpitMailer } from "@meeting-assistant/mail";
import { Config, Effect, Layer } from "effect";
import { HttpMiddleware, HttpRouter, HttpServerRequest } from "effect/http";

import { HttpLayer } from "./http/http.layer.ts";
import { McpLayer } from "./mcp/mcp.layer.ts";

const ServicesLayer = Layer.mergeAll(TodosService.layer, TranscriptsService.layer).pipe(
  Layer.provideMerge(MeetingsService.layer),
  Layer.provide([TodoRepositoryLayer, MeetingRepositoryLayer, TranscriptRepositoryLayer]),
);

export const AppLayer = Layer.mergeAll(HttpLayer, McpLayer).pipe(Layer.provide(ServicesLayer));

export const OrganizationLayer = Layer.unwrap(
  Effect.map(Config.option(Config.String("BOOTSTRAP_ADMIN_EMAIL")), (bootstrapAdminEmail) =>
    OrganizationService.layer({ bootstrapAdminEmail }),
  ),
).pipe(Layer.provide(OrganizationRepositoryLayer));

const isAuthPath = (pathname: string) =>
  pathname === "/api/auth" ||
  pathname.startsWith("/api/auth/") ||
  pathname.startsWith("/.well-known/oauth-") ||
  pathname.startsWith("/.well-known/openid-configuration");

const MailerLayer = Layer.unwrap(
  Effect.map(
    Config.Literals(["mailpit"], "MAIL_TRANSPORT"),
    (transport) => ({ mailpit: MailpitMailer.layerConfig })[transport],
  ),
);

export const AuthLayer = <E, R, DE, DR>(
  auth: Layer.Layer<Auth, E, R>,
  database: Layer.Layer<AuthDatabase, DE, DR>,
) =>
  auth.pipe(
    Layer.provide(database),
    Layer.provide(MailerLayer),
    Layer.provide(SocialSignIn.layerConfig),
  );

export const ApiHandler = <ROut, E, R>(infrastructure: Layer.Layer<ROut, E, R>) =>
  Effect.gen(function* () {
    const auth = yield* Auth;

    const app = yield* HttpRouter.toHttpEffect(
      AppLayer.pipe(
        Layer.provide(OrganizationLayer),
        Layer.provide(infrastructure),
        Layer.provide([SocialSignIn.layerConfig, HmacTranscriptLinks.layerConfig]),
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

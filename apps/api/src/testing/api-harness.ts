import { Postgres } from "@alchemy.run/better-auth/Postgres";
import { NodeServices } from "@effect/platform-node";
import {
  AccessTokenUserNotFoundError,
  Auth,
  AuthSettings,
  BetterAuthUserAccounts,
  HmacTranscriptLinks,
} from "@meeting-assistant/auth";
import { layerSubprocess } from "@meeting-assistant/capability/code-mode";
import { CalendarService } from "@meeting-assistant/core/calendar";
import { MeetingsService, PreJoinCheck } from "@meeting-assistant/core/meetings";
import { OrganizationService } from "@meeting-assistant/core/organization";
import {
  DeletionService,
  SpeechToText,
  TranscriptionService,
} from "@meeting-assistant/core/transcripts";
import {
  BotPolicyRepositoryLayer,
  CalendarRepositoryLayer,
  MeetingRepositoryLayer,
  OrganizationRepositoryLayer,
  TranscriptRepositoryLayer,
} from "@meeting-assistant/database";
import { User, UserId } from "@meeting-assistant/domain/identity/user";
import { FakeMicrosoft365 } from "@meeting-assistant/microsoft-graph/testing";
import { Array, ConfigProvider, DateTime, Effect, Layer, Option, Redacted, Schema } from "effect";
import type { Scope } from "effect";
import { HttpEffect, HttpRouter, HttpServer } from "effect/http";
import type { HttpServerRequest } from "effect/http";
import { SqlClient } from "effect/sql";

import { AppLayer } from "../app.layer.ts";
import { ArchivedSpeechToText } from "./archived-speech-to-text.ts";
import { FakeBotSessions, FakeBotSessionsLayer } from "./fake-bot-sessions.ts";
import { PgTestLayer, TestDatabase, seedMembers, seedUsers } from "./pg-test.ts";
import { RecordedSyncJobs } from "./recorded-sync-jobs.ts";

export const ORIGIN = "http://localhost:23500";

const MCP_RESOURCE = `${ORIGIN}/api/mcp`;

const PROTOCOL_VERSION = "2026-07-28";

export const alice = new User({
  id: UserId.make("user-alice"),
  name: "Alice Example",
  email: "alice@example.com",
});

export const bob = new User({
  id: UserId.make("user-bob"),
  name: "Bob Example",
  email: "bob@example.com",
});

const users = [alice, bob];

const TOKEN_PREFIX = "token-";

const tokenOf = (user: User) => `${TOKEN_PREFIX}${user.id}`;

const StoredUser = Schema.Struct({ id: UserId, name: Schema.String, email: Schema.String });

const epoch = DateTime.toDate(DateTime.makeUnsafe(0));

const sessionOf = (user: User) => ({
  user: {
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: true,
    image: null,
    createdAt: epoch,
    updatedAt: epoch,
  },
  session: {
    id: `session-${user.id}`,
    userId: user.id,
    token: tokenOf(user),
    expiresAt: DateTime.toDate(DateTime.makeUnsafe("2100-01-01T00:00:00.000Z")),
    createdAt: epoch,
    updatedAt: epoch,
    ipAddress: null,
    userAgent: null,
  },
});

const layerAuthOfStoredUsers = Layer.unwrap(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const userWithToken = (token: string) =>
      token.startsWith(TOKEN_PREFIX)
        ? sql`
            select "id", "name", "email" from "users"
            where "id" = ${token.slice(TOKEN_PREFIX.length)}
          `.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(StoredUser))),
            Effect.map((rows) => Option.map(Array.head(rows), (row) => new User(row))),
            Effect.orDie,
          )
        : Effect.succeed(Option.none<User>());

    return Layer.mock(Auth)({
      sessionOf: (headers) =>
        Effect.map(userWithToken(headers["cookie"]?.replace("session=", "") ?? ""), (user) =>
          Option.getOrNull(Option.map(user, sessionOf)),
        ),
      mcpResourceServer: Option.some({
        resource: MCP_RESOURCE,
        accessTokenUserOf: (token: string) =>
          userWithToken(token).pipe(
            Effect.flatMap(Effect.fromOption),
            Effect.mapError(
              () => new AccessTokenUserNotFoundError({ userId: UserId.make("user-unknown") }),
            ),
          ),
      }),
    });
  }),
);

const DirectoryUserAccountsLayer = Layer.unwrap(
  Effect.map(TestDatabase, ({ url }) =>
    BetterAuthUserAccounts.layer.pipe(
      Layer.provide(Auth.layer),
      Layer.provide(Postgres(url, { migrate: false })),
      Layer.provide(
        AuthSettings.layer({
          baseUrl: Option.some(new URL(ORIGIN)),
          trustedOrigins: [],
          microsoft: Option.none(),
          devSignIn: false,
          secret: Option.some(Redacted.make("api-test-better-auth-secret-0123456789")),
        }),
      ),
    ),
  ),
);

const SECONDS_PER_UTTERANCE = 10;

const spokenLine = (index: number) =>
  `Point ${index + 1}: we went through the roadmap item by item and agreed on who does what next.`;

const SpeechToTextLayer = Layer.succeed(SpeechToText, {
  transcribe: (audio) =>
    Effect.succeed({
      utterances: Array.makeBy(
        Math.max(1, Math.floor(audio.durationMs / (SECONDS_PER_UTTERANCE * 1_000))),
        (index) => ({
          startMs: index * SECONDS_PER_UTTERANCE * 1_000,
          endMs: (index + 1) * SECONDS_PER_UTTERANCE * 1_000 - 500,
          text: spokenLine(index),
          speakerLabel: Option.some(index % 2 === 0 ? "A" : "B"),
        }),
      ),
      raw: { provider: "scripted" },
    }),
});

const organizationSettings = { bootstrapAdminEmail: Option.some(alice.email) };

const MeetingsTestLayer = MeetingsService.layer.pipe(
  Layer.provide([
    CalendarService.layer(organizationSettings).pipe(
      Layer.provide([CalendarRepositoryLayer, OrganizationRepositoryLayer]),
    ),
    BotPolicyRepositoryLayer,
  ]),
);

const TranscriptsTestLayer = Layer.mergeAll(TranscriptionService.layer, DeletionService.layer).pipe(
  Layer.provideMerge(MeetingsTestLayer),
  Layer.provide([SpeechToTextLayer, TranscriptRepositoryLayer]),
);

const OrganizationTestLayer = OrganizationService.layer(organizationSettings).pipe(
  Layer.provide(OrganizationRepositoryLayer),
);

const layerPreJoinCheckOfMeetings = Layer.effectDiscard(
  Effect.gen(function* () {
    const meetings = yield* MeetingsService;
    const sessions = yield* FakeBotSessions;

    yield* sessions.connectPreJoinCheck(PreJoinCheck.of({ check: meetings.checkBeforeJoin }));
  }),
);

const ExternalSystemsTestLayer = Layer.mergeAll(
  FakeMicrosoft365.layer({ redirectUri: `${ORIGIN}/api/organization/admin-consent` }),
  RecordedSyncJobs.layer,
  ArchivedSpeechToText.layer,
  NodeServices.layer,
);

export const ApiTestLayer = layerPreJoinCheckOfMeetings.pipe(
  Layer.provideMerge(TranscriptsTestLayer),
  Layer.provideMerge(FakeBotSessionsLayer),
  Layer.provideMerge(OrganizationTestLayer),
  Layer.provideMerge(MeetingRepositoryLayer),
  Layer.provideMerge(Layer.merge(ExternalSystemsTestLayer, DirectoryUserAccountsLayer)),
  Layer.provideMerge(Layer.effectDiscard(seedUsers(users)).pipe(Layer.provideMerge(PgTestLayer))),
);

export const ApiWithMembersTestLayer = Layer.effectDiscard(
  seedMembers(users, DateTime.toDate(DateTime.makeUnsafe(0))),
).pipe(Layer.provideMerge(ApiTestLayer));

const AppTestLayer = AppLayer.pipe(
  Layer.provide([
    layerAuthOfStoredUsers,
    HmacTranscriptLinks.layer({
      secret: Redacted.make("api-test-transcript-link-secret"),
      baseUrl: Option.some(new URL(ORIGIN)),
    }),
    layerSubprocess(),
    HttpServer.layerServices,
    ConfigProvider.layer(ConfigProvider.fromUnknown({ BOOTSTRAP_ADMIN_EMAIL: alice.email })),
  ]),
);

export const serveApi = Effect.gen(function* () {
  const app = yield* HttpRouter.toHttpEffect(AppTestLayer);

  return (request: globalThis.Request) =>
    Effect.flatMap(Effect.context<never>(), (context) =>
      Effect.promise(() =>
        HttpEffect.toWebHandlerWith<never, HttpServerRequest.HttpServerRequest | Scope.Scope>(
          context,
        )(app)(request),
      ),
    );
});

export type Json =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<Json>
  | { readonly [key: string]: Json };

export const httpRequest = (
  user: User,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: { readonly [key: string]: Json },
): globalThis.Request =>
  new Request(new URL(path, ORIGIN), {
    method,
    headers: {
      cookie: `session=${tokenOf(user)}`,
      ...(body === undefined ? undefined : { "content-type": "application/json" }),
    },
    ...(body === undefined ? undefined : { body: JSON.stringify(body) }),
  });

export const toolCall = (
  user: User,
  name: string,
  args: { readonly [key: string]: Json },
): globalThis.Request =>
  new Request(MCP_RESOURCE, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": "tools/call",
      "mcp-name": name,
      authorization: `Bearer ${tokenOf(user)}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "api-test", version: "1.0.0" },
        },
      },
    }),
  });

const lastMessage = (body: string, contentType: string | null) =>
  contentType?.startsWith("text/event-stream") === true
    ? (body
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .at(-1)
        ?.slice("data: ".length) ?? "")
    : body;

const ToolResult = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.optional(Schema.Literal(false)),
    structuredContent: Schema.Unknown,
  }),
});

const ToolError = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.Literal(true),
    content: Schema.Array(Schema.Struct({ type: Schema.Literal("text"), text: Schema.String })),
  }),
});

const textOf = (response: Response) =>
  Effect.promise(() => response.text()).pipe(
    Effect.map((body) => lastMessage(body, response.headers.get("content-type"))),
  );

export const readJson = <S extends Schema.Top>(schema: S, response: Response) =>
  Effect.flatMap(textOf(response), Schema.decodeUnknownEffect(Schema.fromJsonString(schema)));

export const readToolResult = <S extends Schema.Top>(schema: S, response: Response) =>
  readJson(ToolResult, response).pipe(
    Effect.flatMap(({ result }) => Schema.decodeUnknownEffect(schema)(result.structuredContent)),
  );

export const readToolErrorText = (response: Response) =>
  readJson(ToolError, response).pipe(
    Effect.map(({ result }) => result.content.map((part) => part.text).join("")),
  );

export const readToolError = <S extends Schema.Top>(schema: S, response: Response) =>
  readToolErrorText(response).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(schema))),
  );

import { NodeServices } from "@effect/platform-node";
import { AccessTokenUserNotFoundError, Auth, HmacTranscriptLinks } from "@meeting-assistant/auth";
import { layerSubprocess } from "@meeting-assistant/capability/code-mode";
import { CalendarService } from "@meeting-assistant/core/calendar";
import { MeetingsService, PreJoinCheck } from "@meeting-assistant/core/meetings";
import { OrganizationService, UserAccounts } from "@meeting-assistant/core/organization";
import {
  SpeechToText,
  SpeechToTextArchive,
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

import { AppLayer } from "../app.layer.ts";
import { FakeBotSessions, FakeBotSessionsLayer } from "./fake-bot-sessions.ts";
import { PgTestLayer, seedUsers } from "./pg-test.ts";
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

const tokenOf = (user: User) => `token-${user.id}`;

const userWithToken = (token: string) =>
  Option.fromUndefinedOr(users.find((user) => tokenOf(user) === token));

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

const AuthAsTestUsers = Layer.mock(Auth)({
  sessionOf: (headers) =>
    Effect.succeed(
      Option.getOrNull(
        Option.map(userWithToken(headers["cookie"]?.replace("session=", "") ?? ""), sessionOf),
      ),
    ),
  mcpResourceServer: Option.some({
    resource: MCP_RESOURCE,
    accessTokenUserOf: (token: string) =>
      Effect.fromOption(userWithToken(token)).pipe(
        Effect.mapError(
          () => new AccessTokenUserNotFoundError({ userId: UserId.make("user-unknown") }),
        ),
      ),
  }),
});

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

export const TranscriptionLayer = TranscriptionService.layer.pipe(
  Layer.provideMerge(MeetingsTestLayer),
  Layer.provide([
    SpeechToTextLayer,
    Layer.succeed(SpeechToTextArchive, { put: () => Effect.void }),
    TranscriptRepositoryLayer,
  ]),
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
  Layer.mock(UserAccounts)({}),
  NodeServices.layer,
);

export const ApiTestLayer = layerPreJoinCheckOfMeetings.pipe(
  Layer.provideMerge(TranscriptionLayer),
  Layer.provideMerge(FakeBotSessionsLayer),
  Layer.provideMerge(OrganizationTestLayer),
  Layer.provideMerge(MeetingRepositoryLayer),
  Layer.provideMerge(ExternalSystemsTestLayer),
  Layer.provideMerge(Layer.effectDiscard(seedUsers(users)).pipe(Layer.provideMerge(PgTestLayer))),
);

const AppTestLayer = AppLayer.pipe(
  Layer.provide([
    AuthAsTestUsers,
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
  const context = yield* Effect.context<never>();

  const handler = HttpEffect.toWebHandlerWith<
    never,
    HttpServerRequest.HttpServerRequest | Scope.Scope
  >(context)(app);

  return (request: globalThis.Request) => Effect.promise(() => handler(request));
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
  method: "GET" | "POST" | "PUT" | "PATCH",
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

import { BetterAuth } from "@alchemy.run/better-auth";
import { mcp } from "@better-auth/mcp";
import { User, UserId } from "@meeting-assistant/domain/identity/user";
import { RuntimeContext } from "alchemy";
import type { ValidateUserInfoSource } from "better-auth";
import { getDpopJktFromPayload, verifyJwsAccessToken } from "better-auth/oauth2";
import { jwt } from "better-auth/plugins";
import { Context, Effect, Layer, Option, Redacted, Result, Schema } from "effect";
import type { Headers } from "effect/http";

import {
  AccessTokenUserNotFoundError,
  AccessTokenVerificationUnavailableError,
  InvalidAccessTokenError,
  SenderConstrainedAccessTokenError,
} from "./access-token.errors.ts";
import type { AccessTokenError } from "./access-token.errors.ts";
import { AuthSettings } from "./auth-settings.ts";
import type { MicrosoftSignInSettings } from "./auth-settings.ts";
import { DEV_SIGN_IN_METHOD, devSignIn } from "./dev-sign-in.ts";
import { DIRECTORY_SYNC_METHOD, directoryUsers } from "./directory-users.ts";
import type { DirectoryUser } from "./directory-users.ts";
import { checkSignIn, SignInSource } from "./microsoft-claims.ts";
import { SignInRefusedError } from "./sign-in.errors.ts";

const PASSWORD_PATHS = [
  "/sign-in/email",
  "/sign-up/email",
  "/send-verification-email",
  "/verify-email",
  "/request-password-reset",
  "/reset-password",
  "/change-password",
  "/verify-password",
  "/change-email",
];

const microsoftProvider = (settings: MicrosoftSignInSettings) => ({
  microsoft: {
    clientId: settings.clientId,
    clientSecret: Redacted.value(settings.clientSecret),
    tenantId: settings.tenantId,
    authority: settings.authority.origin,
    prompt: "select_account" as const,
    disableProfilePhoto: true,
    mapProfileToUser: (profile: {
      readonly email?: string;
      readonly preferred_username?: string;
    }) => ({
      email: profile.email ?? profile.preferred_username,
    }),
  },
});

const MCP_PATH = "/api/mcp";

const mcpPlugins = (resource: string) => [
  jwt({ schema: { jwks: { modelName: "jwks" } } }),
  mcp({
    loginPage: "/sign-in",
    consentPage: "/oauth/consent",
    resource,
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    clientRegistrationDefaultApplicationType: "infer",
    schema: {
      oauthClient: { modelName: "oauthClients" },
      oauthResource: { modelName: "oauthResources" },
      oauthClientResource: { modelName: "oauthClientResources" },
      oauthRefreshToken: { modelName: "oauthRefreshTokens" },
      oauthAccessToken: { modelName: "oauthAccessTokens" },
      oauthConsent: { modelName: "oauthConsents" },
      oauthClientAssertion: { modelName: "oauthClientAssertions" },
    },
  }),
];

const AccessTokenSubject = Schema.Struct({ sub: Schema.String });

export interface McpResourceServerApi {
  readonly resource: string;
  readonly accessTokenUserOf: (token: string) => Effect.Effect<User, AccessTokenError>;
}

const makeAuth = Effect.gen(function* () {
  const settings = yield* AuthSettings;
  const baseURL = Option.map(settings.baseUrl, (url) => url.origin);
  const mcpResource = Option.map(baseURL, (origin) => new URL(MCP_PATH, origin).href);

  const signInPolicy = {
    tenantId: Option.map(settings.microsoft, (microsoft) => microsoft.tenantId),
    trustedMethods: [DIRECTORY_SYNC_METHOD, ...(settings.devSignIn ? [DEV_SIGN_IN_METHOD] : [])],
  };

  const validateUserInfo = ({ source }: { readonly source: ValidateUserInfoSource }) =>
    Result.match(
      Result.flatMap(
        Result.mapError(
          Schema.decodeResult(SignInSource)(source),
          () => new SignInRefusedError({ code: "missing_claims" }),
        ),
        (decoded) => checkSignIn(decoded, signInPolicy),
      ),
      {
        onSuccess: () => undefined,
        onFailure: (refusal) => ({ error: refusal.code }),
      },
    );

  const betterAuth = yield* BetterAuth({
    basePath: "/api/auth",
    baseURL: Option.getOrUndefined(baseURL),
    trustedOrigins: [...settings.trustedOrigins],
    disabledPaths: ["/token", ...PASSWORD_PATHS],
    ...Option.match(settings.secret, {
      onNone: () => ({}),
      onSome: (secret) => ({ secret: Redacted.value(secret) }),
    }),
    plugins: [
      ...Option.match(mcpResource, { onNone: () => [], onSome: mcpPlugins }),
      ...(settings.devSignIn ? [devSignIn()] : []),
      directoryUsers(),
    ],
    user: { modelName: "users", validateUserInfo },
    session: { modelName: "sessions" },
    account: { modelName: "accounts", accountLinking: { disableImplicitLinking: true } },
    verification: { modelName: "verifications" },
    socialProviders: Option.match(settings.microsoft, {
      onNone: () => ({}),
      onSome: microsoftProvider,
    }),
  });

  const accessTokenUserOf = (resource: string) =>
    Effect.fn("Auth.accessTokenUserOf")(function* (token: string) {
      const instance = yield* betterAuth.auth;

      const context = yield* Effect.tryPromise({
        try: () => instance.$context,
        catch: (cause) =>
          new AccessTokenVerificationUnavailableError({ operation: "readIssuer", cause }),
      });

      const keys = yield* betterAuth.api
        .getJwks()
        .pipe(
          Effect.mapError(
            (cause) =>
              new AccessTokenVerificationUnavailableError({ operation: "readKeys", cause }),
          ),
        );

      const claims = yield* Effect.tryPromise({
        try: () =>
          verifyJwsAccessToken(token, {
            jwksFetch: () => Promise.resolve(keys),
            verifyOptions: {
              issuer: context.baseURL,
              audience: resource,
              requiredClaims: ["azp"],
            },
          }),
        catch: (cause) => new InvalidAccessTokenError({ cause }),
      });

      if (getDpopJktFromPayload(claims) !== undefined) {
        return yield* new SenderConstrainedAccessTokenError();
      }

      const { sub } = yield* Schema.decodeUnknownEffect(AccessTokenSubject)(claims).pipe(
        Effect.mapError((cause) => new InvalidAccessTokenError({ cause })),
      );

      const user = yield* Effect.tryPromise({
        try: () => context.internalAdapter.findUserById(sub),
        catch: (cause) =>
          new AccessTokenVerificationUnavailableError({ operation: "findUser", cause }),
      });

      if (user === null) {
        return yield* new AccessTokenUserNotFoundError({ userId: UserId.make(sub) });
      }

      return new User({ id: UserId.make(user.id), name: user.name, email: user.email });
    }, Effect.provide(RuntimeContext.phantom));

  const mcpResourceServer = Option.map(mcpResource, (resource): McpResourceServerApi => ({
    resource,
    accessTokenUserOf: accessTokenUserOf(resource),
  }));

  const ensureDirectoryUser = Effect.fn("Auth.ensureDirectoryUser")(function* (
    person: DirectoryUser,
  ) {
    const { userId } = yield* betterAuth.api.ensureDirectoryUser({ body: person });

    return userId;
  }, Effect.provide(RuntimeContext.phantom));

  return {
    handle: betterAuth.fetch.pipe(Effect.provide(RuntimeContext.phantom)),
    mcpResourceServer,
    ensureDirectoryUser,
    sessionOf: (headers: Headers.Headers) =>
      betterAuth
        .getSession(new globalThis.Headers(Object.entries(headers)))
        .pipe(Effect.provide(RuntimeContext.phantom)),
  };
});

export class Auth extends Context.Service<Auth, Effect.Success<typeof makeAuth>>()(
  "meeting-assistant/auth/Auth",
) {
  static readonly layer = Layer.effect(this, makeAuth);
}

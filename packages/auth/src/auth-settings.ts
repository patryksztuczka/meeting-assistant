import { Config, ConfigProvider, Context, Effect, Layer, Option } from "effect";
import type { Redacted } from "effect";

import { checkDevSignIn } from "./dev-sign-in.ts";

export interface MicrosoftSignInSettings {
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted;
  readonly authority: URL;
}

export interface AuthSettingsApi {
  readonly baseUrl: Option.Option<URL>;
  readonly trustedOrigins: ReadonlyArray<string>;
  readonly microsoft: Option.Option<MicrosoftSignInSettings>;
  readonly devSignIn: boolean;
  readonly secret: Option.Option<Redacted.Redacted>;
}

const MICROSOFT_AUTHORITY = new URL("https://login.microsoftonline.com");

const originsFrom = (value: string) =>
  value
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin !== "");

const microsoftConfig = Config.all({
  tenantId: Config.String("MICROSOFT_TENANT_ID"),
  clientId: Config.String("MICROSOFT_CLIENT_ID"),
  clientSecret: Config.Redacted("MICROSOFT_CLIENT_SECRET"),
}).pipe(Config.option);

const devSignInConfig = Config.all({
  enabled: Config.Boolean("DEV_SIGN_IN").pipe(Config.withDefault(false)),
  appEnv: Config.Literals(["development", "production"], "APP_ENV").pipe(
    Config.withDefault("production"),
  ),
  baseUrl: Config.URL("AUTH_BASE_URL").pipe(Config.option),
}).pipe(
  Config.mapEffect(({ enabled, appEnv, baseUrl }) =>
    enabled
      ? Effect.fromResult(checkDevSignIn({ appEnv, baseUrl })).pipe(
          Effect.as(true),
          Effect.mapError(
            (refusal) =>
              new Config.ConfigError(new ConfigProvider.SourceError({ message: refusal.message })),
          ),
        )
      : Effect.succeed(false),
  ),
);

export class AuthSettings extends Context.Service<AuthSettings, AuthSettingsApi>()(
  "meeting-assistant/auth/AuthSettings",
) {
  static readonly layer = (settings: AuthSettingsApi) => Layer.succeed(this, settings);

  static readonly layerConfig = Layer.unwrap(
    Effect.gen(function* () {
      const baseUrl = yield* Config.URL("AUTH_BASE_URL").pipe(Config.option);

      const trustedOrigins = yield* Config.String("AUTH_TRUSTED_ORIGINS").pipe(
        Config.withDefault(""),
      );

      const microsoft = yield* microsoftConfig;
      const devSignIn = yield* devSignInConfig;

      return AuthSettings.layer({
        baseUrl,
        trustedOrigins: originsFrom(trustedOrigins),
        microsoft: Option.map(microsoft, (credentials) => ({
          ...credentials,
          authority: MICROSOFT_AUTHORITY,
        })),
        devSignIn,
        secret: Option.none(),
      });
    }),
  );
}

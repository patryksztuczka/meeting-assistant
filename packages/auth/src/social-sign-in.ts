import type { SocialProvider } from "@meeting-assistant/domain/identity/sign-in-methods";
import { Config, Context, Effect, Layer, Option } from "effect";
import type { Redacted } from "effect";

export interface OAuthCredentials {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted;
}

export interface SocialSignInApi {
  readonly github: Option.Option<OAuthCredentials>;
  readonly google: Option.Option<OAuthCredentials>;
}

const githubCredentials = Config.all({
  clientId: Config.String("GITHUB_CLIENT_ID"),
  clientSecret: Config.Redacted("GITHUB_CLIENT_SECRET"),
}).pipe(Config.option);

const googleCredentials = Config.all({
  clientId: Config.String("GOOGLE_CLIENT_ID"),
  clientSecret: Config.Redacted("GOOGLE_CLIENT_SECRET"),
}).pipe(Config.option);

export const enabledProviders = (settings: SocialSignInApi): ReadonlyArray<SocialProvider> => [
  ...(Option.isSome(settings.github) ? (["github"] as const) : []),
  ...(Option.isSome(settings.google) ? (["google"] as const) : []),
];

export class SocialSignIn extends Context.Service<SocialSignIn, SocialSignInApi>()(
  "meeting-assistant/auth/SocialSignIn",
) {
  static readonly layer = (settings: SocialSignInApi) => Layer.succeed(this, settings);

  static readonly layerConfig = Layer.unwrap(
    Effect.gen(function* () {
      const github = yield* githubCredentials;
      const google = yield* googleCredentials;

      return SocialSignIn.layer({ github, google });
    }),
  );
}

import { Config, Context, Effect, Layer, Option } from "effect";
import type { Redacted } from "effect";

export interface MicrosoftAppApi {
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted;
  readonly appOrigin: URL;
  readonly notificationOrigin: Option.Option<URL>;
}

export const notificationOriginOf = (
  configured: Option.Option<URL>,
  authBaseUrl: Option.Option<URL>,
): Option.Option<URL> =>
  Option.orElse(configured, () => Option.filter(authBaseUrl, (url) => url.protocol === "https:"));

export class MicrosoftApp extends Context.Service<MicrosoftApp, MicrosoftAppApi>()(
  "meeting-assistant/microsoft-graph/MicrosoftApp",
) {
  static readonly layer = (settings: MicrosoftAppApi) => Layer.succeed(this, settings);

  static readonly layerConfig = Layer.unwrap(
    Effect.gen(function* () {
      const tenantId = yield* Config.String("MICROSOFT_TENANT_ID");
      const clientId = yield* Config.String("MICROSOFT_CLIENT_ID");
      const clientSecret = yield* Config.Redacted("MICROSOFT_CLIENT_SECRET");
      const configured = yield* Config.URL("GRAPH_NOTIFICATION_ORIGIN").pipe(Config.option);
      const appOrigin = yield* Config.URL("AUTH_BASE_URL");

      return MicrosoftApp.layer({
        tenantId,
        clientId,
        clientSecret,
        appOrigin,
        notificationOrigin: notificationOriginOf(configured, Option.some(appOrigin)),
      });
    }),
  );
}

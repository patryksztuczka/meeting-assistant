import {
  ConnectionNotGrantedError,
  MicrosoftTenant,
  MicrosoftUnavailableError,
} from "@meeting-assistant/core/organization";
import { Duration, Effect, Layer, Predicate, Redacted, Schedule, Schema } from "effect";

import { GRAPH_DEFAULT_SCOPE, GraphToken } from "./graph-token.ts";
import { MicrosoftApp } from "./microsoft-app.ts";

export const ADMIN_CONSENT_PATH = "/api/organization/admin-consent";

const REQUIRED_ROLES = ["Calendars.Read", "User.Read.All"];

const ROLES_RECHECK_EVERY = Duration.seconds(5);

const ROLES_RECHECKS = 6;

const AccessTokenClaims = Schema.Struct({
  tid: Schema.String,
  roles: Schema.optional(Schema.Array(Schema.String)),
});

const ClaimsSegment = Schema.StringFromBase64Url.pipe(
  Schema.decodeTo(Schema.fromJsonString(AccessTokenClaims)),
);

const decodeClaims = Schema.decodeEffect(ClaimsSegment);

const claimsOf = (accessToken: Redacted.Redacted<string>) =>
  decodeClaims(Redacted.value(accessToken).split(".")[1] ?? "").pipe(
    Effect.mapError((cause) => new MicrosoftUnavailableError({ cause })),
  );

const layer = Layer.effect(
  MicrosoftTenant,
  Effect.gen(function* () {
    const app = yield* MicrosoftApp;
    const token = yield* GraphToken;

    const adminConsentUrl = (state: string): string => {
      const url = new URL(
        `https://login.microsoftonline.com/${encodeURIComponent(app.tenantId)}/v2.0/adminconsent`,
      );

      url.searchParams.set("client_id", app.clientId);
      url.searchParams.set("scope", GRAPH_DEFAULT_SCOPE);
      url.searchParams.set("redirect_uri", new URL(ADMIN_CONSENT_PATH, app.appOrigin).href);
      url.searchParams.set("state", state);

      return url.href;
    };

    const checkGrant = Effect.gen(function* () {
      const accessToken = yield* token.refresh.pipe(
        Effect.mapError((cause) => new MicrosoftUnavailableError({ cause })),
      );

      const claims = yield* claimsOf(accessToken);

      if (claims.tid.toLowerCase() !== app.tenantId.toLowerCase()) {
        return yield* new ConnectionNotGrantedError({ missingRoles: REQUIRED_ROLES });
      }

      const roles = new Set(claims.roles ?? []);
      const missingRoles = REQUIRED_ROLES.filter((role) => !roles.has(role));

      if (missingRoles.length > 0) return yield* new ConnectionNotGrantedError({ missingRoles });
    });

    const verifyConnection = checkGrant.pipe(
      Effect.retry({
        schedule: Schedule.spaced(ROLES_RECHECK_EVERY),
        times: ROLES_RECHECKS,
        while: Predicate.isTagged("ConnectionNotGrantedError"),
      }),
      Effect.withSpan("GraphMicrosoftTenant.verifyConnection"),
    );

    return MicrosoftTenant.of({ adminConsentUrl, verifyConnection });
  }),
).pipe(Layer.provide(GraphToken.layer));

export const GraphMicrosoftTenant = { layer };

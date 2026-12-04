// @effect-diagnostics unstableApiUsage:off -- the Connection's single-use state needs secure random bytes and SHA-256 from Crypto (defaults.random), and tsconfig.base.json does not list effect/Crypto in allowedUnstableApis yet.
import type { User } from "@meeting-assistant/domain/identity/user";
import { ConnectionLink } from "@meeting-assistant/domain/organization/organization";
import type { NotAnAdminError } from "@meeting-assistant/domain/organization/organization.errors";
import { Context, Crypto, DateTime, Effect, Layer, Option, Predicate, Schedule } from "effect";
import { Base64Url, Hex } from "effect/encoding";

import { MicrosoftTenant } from "./microsoft-tenant.ts";
import { OrganizationJobs } from "./organization-jobs.ts";
import { OrganizationService } from "./organization.service.ts";
import { OrganizationStore } from "./organization.store.ts";
import type {
  AdminConsentCallback,
  ConnectionOutcome,
  OrganizationSettings,
} from "./organization.ts";

export interface ConnectionServiceApi {
  readonly startConnection: (user: User) => Effect.Effect<ConnectionLink, NotAnAdminError>;
  readonly completeConnection: (callback: AdminConsentCallback) => Effect.Effect<ConnectionOutcome>;
  readonly requestDirectorySync: Effect.Effect<void>;
}

const STATE_BYTES = 32;

const STATE_LIFETIME = { hours: 1 };

const PUBLISH_RETRIES = 2;

const make = Effect.gen(function* () {
  const organization = yield* OrganizationService;
  const store = yield* OrganizationStore;
  const tenant = yield* MicrosoftTenant;
  const jobs = yield* OrganizationJobs;
  const crypto = yield* Crypto.Crypto;

  const hashOf = (state: string) =>
    crypto
      .digest("SHA-256", new TextEncoder().encode(state))
      .pipe(Effect.map(Hex.encode), Effect.orDie);

  const startConnection = Effect.fn("ConnectionService.startConnection")(function* (user: User) {
    yield* organization.requireAdmin(user, "connect Microsoft 365");

    const now = yield* DateTime.now;
    const state = Base64Url.encode(yield* crypto.randomBytes(STATE_BYTES).pipe(Effect.orDie));
    const expiresAt = DateTime.add(now, STATE_LIFETIME);

    yield* store.createConsentRequest({
      stateHash: yield* hashOf(state),
      requestedBy: user.id,
      createdAt: now,
      expiresAt,
    });

    const { connection } = yield* store.load;

    return new ConnectionLink({
      consentUrl: tenant.adminConsentUrl(state),
      expiresAt,
      connectedSince: Option.getOrNull(Option.map(connection, ({ connectedAt }) => connectedAt)),
    });
  });

  const requestDirectorySync = jobs.requestDirectorySync.pipe(
    Effect.retry({
      times: PUBLISH_RETRIES,
      schedule: Schedule.exponential("200 millis"),
      while: Predicate.isTagged("OrganizationJobPublishError"),
    }),
    Effect.catchTag("OrganizationJobPublishError", (error) =>
      Effect.logError("Directory sync not requested", error),
    ),
    Effect.withSpan("ConnectionService.requestDirectorySync"),
  );

  const completeConnection = Effect.fn("ConnectionService.completeConnection")(function* (
    callback: AdminConsentCallback,
  ) {
    if (Option.isNone(callback.state)) {
      yield* Effect.logWarning("Admin Consent callback without a state");

      return "invalid" as const;
    }

    const now = yield* DateTime.now;

    const requestedBy = yield* store.consumeConsentRequest(
      yield* hashOf(callback.state.value),
      now,
    );

    if (Option.isNone(requestedBy)) {
      yield* Effect.logWarning("Admin Consent callback with an unknown, used or expired state");

      return "invalid" as const;
    }

    if (Option.isSome(callback.error)) {
      yield* Effect.logInfo("Admin Consent refused", { error: callback.error.value });

      return "refused" as const;
    }

    const granted = yield* tenant.verifyConnection.pipe(
      Effect.as(true),
      Effect.catchTags({
        ConnectionNotGrantedError: (error) =>
          Effect.as(Effect.logWarning("Admin Consent given without every role", error), false),
        MicrosoftUnavailableError: (error) =>
          Effect.as(Effect.logError("Connection not verified", error), false),
      }),
    );

    if (!granted) {
      return "not_granted" as const;
    }

    yield* store.saveConnection({ connectedAt: now, connectedBy: requestedBy });

    yield* Effect.logInfo("Microsoft 365 connected", {
      connectedBy: requestedBy.value,
      reportedTenant: Option.getOrNull(callback.tenant),
    });

    yield* requestDirectorySync;

    return "connected" as const;
  });

  return { startConnection, completeConnection, requestDirectorySync };
});

export class ConnectionService extends Context.Service<ConnectionService, ConnectionServiceApi>()(
  "meeting-assistant/core/organization/ConnectionService",
) {
  static readonly layerNoDeps = Layer.effect(this, make);

  static readonly layer = (settings: OrganizationSettings) =>
    this.layerNoDeps.pipe(Layer.provide(OrganizationService.layer(settings)));
}

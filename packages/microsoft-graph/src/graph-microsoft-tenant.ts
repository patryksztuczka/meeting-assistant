import { MicrosoftTenant } from "@meeting-assistant/core/organization";
import { Effect, Layer } from "effect";

import { MicrosoftApp } from "./microsoft-app.ts";

const adminConsentUrl = (): string => {
  throw new Error("GraphMicrosoftTenant.adminConsentUrl is not built yet");
};

const layer = Layer.effect(
  MicrosoftTenant,
  Effect.gen(function* () {
    yield* MicrosoftApp;

    return MicrosoftTenant.of({
      adminConsentUrl,
      verifyConnection: Effect.die("GraphMicrosoftTenant.verifyConnection is not built yet"),
    });
  }),
);

export const GraphMicrosoftTenant = { layer };

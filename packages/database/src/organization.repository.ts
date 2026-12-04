import { OrganizationStore } from "@meeting-assistant/core/organization";
import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";

const notBuilt = (method: string) =>
  Effect.die(`OrganizationRepository.${method} is not built yet`);

export const OrganizationRepositoryLayer = Layer.effect(
  OrganizationStore,
  Effect.gen(function* () {
    yield* SqlClient.SqlClient;

    return OrganizationStore.of({
      load: notBuilt("load"),
      savePolicy: () => notBuilt("savePolicy"),
      saveConnection: () => notBuilt("saveConnection"),
      applyDirectory: () => notBuilt("applyDirectory"),
      addBootstrapAdmin: () => notBuilt("addBootstrapAdmin"),
      setAdmin: () => notBuilt("setAdmin"),
      createConsentRequest: () => notBuilt("createConsentRequest"),
      consumeConsentRequest: () => notBuilt("consumeConsentRequest"),
    });
  }),
);

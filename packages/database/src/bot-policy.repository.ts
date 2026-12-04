import { BotPolicyStore } from "@meeting-assistant/core/meetings";
import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";

const notBuilt = (method: string) => Effect.die(`BotPolicyRepository.${method} is not built yet`);

export const BotPolicyRepositoryLayer = Layer.effect(
  BotPolicyStore,
  Effect.gen(function* () {
    yield* SqlClient.SqlClient;

    return BotPolicyStore.of({
      of: () => notBuilt("of"),
      set: () => notBuilt("set"),
    });
  }),
);

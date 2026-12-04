import { CalendarEventStore, CalendarSyncStore } from "@meeting-assistant/core/calendar";
import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";

const notBuilt = (method: string) => Effect.die(`CalendarRepository.${method} is not built yet`);

const CalendarEventRepositoryLayer = Layer.effect(
  CalendarEventStore,
  Effect.gen(function* () {
    yield* SqlClient.SqlClient;

    return CalendarEventStore.of({
      apply: () => notBuilt("apply"),
      storedIn: () => notBuilt("storedIn"),
      storedOfSeries: () => notBuilt("storedOfSeries"),
      copyRefs: () => notBuilt("copyRefs"),
      groups: () => notBuilt("groups"),
      revisions: () => notBuilt("revisions"),
      forgetEndedBefore: () => notBuilt("forgetEndedBefore"),
    });
  }),
);

const CalendarSyncRepositoryLayer = Layer.effect(
  CalendarSyncStore,
  Effect.gen(function* () {
    yield* SqlClient.SqlClient;

    return CalendarSyncStore.of({
      subscriptionsById: () => notBuilt("subscriptionsById"),
      subscriptionOf: () => notBuilt("subscriptionOf"),
      saveSubscription: () => notBuilt("saveSubscription"),
      removeSubscription: () => notBuilt("removeSubscription"),
      statesOf: () => notBuilt("statesOf"),
      saveState: () => notBuilt("saveState"),
      claimRun: () => notBuilt("claimRun"),
      completeRun: () => notBuilt("completeRun"),
    });
  }),
);

export const CalendarRepositoryLayer = Layer.mergeAll(
  CalendarEventRepositoryLayer,
  CalendarSyncRepositoryLayer,
);

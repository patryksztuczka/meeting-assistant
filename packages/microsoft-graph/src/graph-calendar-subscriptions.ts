import { CalendarSubscriptions } from "@meeting-assistant/core/calendar";
import { Effect, Layer, Option } from "effect";

import { MicrosoftApp } from "./microsoft-app.ts";

const notBuilt = (method: string) =>
  Effect.die(`GraphCalendarSubscriptions.${method} is not built yet`);

const layer = Layer.effect(
  CalendarSubscriptions,
  Effect.gen(function* () {
    const app = yield* MicrosoftApp;

    return CalendarSubscriptions.of({
      enabled: Option.isSome(app.notificationOrigin),
      create: () => notBuilt("create"),
      renew: () => notBuilt("renew"),
      reauthorize: () => notBuilt("reauthorize"),
      remove: () => notBuilt("remove"),
    });
  }),
);

export const GraphCalendarSubscriptions = { layer };

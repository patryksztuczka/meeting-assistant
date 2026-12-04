import { CalendarSource } from "@meeting-assistant/core/calendar";
import { Effect, Layer } from "effect";

import { MicrosoftApp } from "./microsoft-app.ts";

const notBuilt = (method: string) => Effect.die(`GraphCalendarSource.${method} is not built yet`);

const layer = Layer.effect(
  CalendarSource,
  Effect.gen(function* () {
    yield* MicrosoftApp;

    return CalendarSource.of({
      getEvent: () => notBuilt("getEvent"),
      listWindow: () => notBuilt("listWindow"),
      listOccurrences: () => notBuilt("listOccurrences"),
      readChanges: () => notBuilt("readChanges"),
    });
  }),
);

export const GraphCalendarSource = { layer };

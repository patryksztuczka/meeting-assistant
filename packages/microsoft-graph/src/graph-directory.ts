import { Directory } from "@meeting-assistant/core/organization";
import { Effect, Layer } from "effect";

import { MicrosoftApp } from "./microsoft-app.ts";

const layer = Layer.effect(
  Directory,
  Effect.gen(function* () {
    yield* MicrosoftApp;

    return Directory.of({
      listPeople: Effect.die("GraphDirectory.listPeople is not built yet"),
    });
  }),
);

export const GraphDirectory = { layer };

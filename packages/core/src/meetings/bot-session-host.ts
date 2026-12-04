import { Context } from "effect";
import type { DateTime, Effect, Option } from "effect";

import type { DriverMemory } from "./bot-session-machine.ts";

export interface BotSessionHostApi {
  readonly loadMemory: Effect.Effect<Option.Option<DriverMemory>>;
  readonly saveMemory: (memory: DriverMemory) => Effect.Effect<void>;
  readonly wakeAt: (at: Option.Option<DateTime.Utc>) => Effect.Effect<void>;
  readonly forget: Effect.Effect<void>;
}

export class BotSessionHost extends Context.Service<BotSessionHost, BotSessionHostApi>()(
  "meeting-assistant/core/meetings/BotSessionHost",
) {}

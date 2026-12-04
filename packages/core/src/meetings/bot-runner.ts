import type { BotLaunch } from "@meeting-assistant/domain/meetings/bot-protocol";
import { Context } from "effect";
import type { Effect } from "effect";

import type { BotStartError } from "./meetings.errors.ts";

export interface BotObservation {
  readonly running: boolean;
}

export interface BotRunnerApi {
  readonly observe: Effect.Effect<BotObservation>;
  readonly start: (launch: BotLaunch) => Effect.Effect<void, BotStartError>;
  readonly stop: Effect.Effect<void>;
  readonly kill: Effect.Effect<void>;
}

export class BotRunner extends Context.Service<BotRunner, BotRunnerApi>()(
  "meeting-assistant/core/meetings/BotRunner",
) {}

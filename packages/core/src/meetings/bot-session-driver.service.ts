import { Context } from "effect";
import type { Effect } from "effect";

import type { BotSessionMessage } from "./bot-session-machine.ts";
import type { BotSessionUnavailableError, RecordingPartRejectedError } from "./meetings.errors.ts";
import type { RecordingPart } from "./recording-archive.ts";

export interface BotSessionDriverApi {
  readonly receive: (message: BotSessionMessage) => Effect.Effect<void, BotSessionUnavailableError>;
  readonly acceptRecordingPart: (
    part: RecordingPart,
  ) => Effect.Effect<void, RecordingPartRejectedError | BotSessionUnavailableError>;
}

export class BotSessionDriver extends Context.Service<BotSessionDriver, BotSessionDriverApi>()(
  "meeting-assistant/core/meetings/BotSessionDriver",
) {}

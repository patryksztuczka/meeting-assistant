import type { BotSessionId } from "@meeting-assistant/domain/meetings/meeting";
import { Context } from "effect";
import type { Effect } from "effect";

import type { MailboxMessage } from "./bot-session-machine.ts";
import type { BotSessionUnavailableError } from "./meetings.errors.ts";

export interface BotSessionMailboxApi {
  readonly send: (
    id: BotSessionId,
    message: MailboxMessage,
  ) => Effect.Effect<void, BotSessionUnavailableError>;
}

export class BotSessionMailbox extends Context.Service<BotSessionMailbox, BotSessionMailboxApi>()(
  "meeting-assistant/core/meetings/BotSessionMailbox",
) {}

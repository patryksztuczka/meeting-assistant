import type { UserId } from "@meeting-assistant/domain/identity/user";
import type { BotPolicy } from "@meeting-assistant/domain/organization/organization";
import { Context } from "effect";
import type { DateTime, Effect, Option } from "effect";

export interface BotPolicyStoreApi {
  readonly of: (userIds: ReadonlyArray<UserId>) => Effect.Effect<ReadonlyMap<UserId, BotPolicy>>;
  readonly set: (
    userId: UserId,
    botPolicy: Option.Option<BotPolicy>,
    at: DateTime.Utc,
  ) => Effect.Effect<void>;
}

export class BotPolicyStore extends Context.Service<BotPolicyStore, BotPolicyStoreApi>()(
  "meeting-assistant/core/meetings/BotPolicyStore",
) {}

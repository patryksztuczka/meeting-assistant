import { BotPolicyStore } from "@meeting-assistant/core/meetings";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { BotPolicy } from "@meeting-assistant/domain/organization/organization";
import { Effect, Layer, Option, Schema } from "effect";
import type { DateTime } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";

const BotPolicyRow = Schema.Struct({ userId: UserId, botPolicy: BotPolicy });

const SaveBotPolicy = Schema.Struct({
  userId: UserId,
  botPolicy: BotPolicy,
  updatedAt: Schema.DateTimeUtcFromDate,
});

export const BotPolicyRepositoryLayer = Layer.effect(
  BotPolicyStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const findBotPolicies = SqlSchema.findAll({
      Request: Schema.Array(UserId),
      Result: BotPolicyRow,
      execute: (userIds) => sql`
        select "userId", "botPolicy" from "bot_policies" where ${sql.in("userId", userIds)}
      `,
    });

    const upsertBotPolicy = SqlSchema.void({
      Request: SaveBotPolicy,
      execute: (row) => sql`
        insert into "bot_policies" ${sql.insert(row)}
        on conflict ("userId") do update set
          "botPolicy" = excluded."botPolicy",
          "updatedAt" = excluded."updatedAt"
      `,
    });

    const deleteBotPolicy = SqlSchema.void({
      Request: UserId,
      execute: (userId) => sql`delete from "bot_policies" where "userId" = ${userId}`,
    });

    return BotPolicyStore.of({
      of: (userIds) =>
        findBotPolicies(userIds).pipe(
          Effect.map((rows) => new Map(rows.map((row) => [row.userId, row.botPolicy]))),
          Effect.orDie,
          Effect.withSpan("BotPolicyRepository.of"),
        ),
      set: (userId: UserId, botPolicy: Option.Option<BotPolicy>, at: DateTime.Utc) =>
        Option.match(botPolicy, {
          onNone: () => deleteBotPolicy(userId),
          onSome: (chosen) => upsertBotPolicy({ userId, botPolicy: chosen, updatedAt: at }),
        }).pipe(Effect.orDie, Effect.withSpan("BotPolicyRepository.set")),
    });
  }),
);

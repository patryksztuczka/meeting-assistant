import { assert, describe, layer } from "@effect/vitest";
import { BotPolicyStore } from "@meeting-assistant/core/meetings";
import { UserId } from "@meeting-assistant/domain/identity/user";
import { DateTime, Effect, Layer, Option } from "effect";
import { SqlClient } from "effect/sql";

import { BotPolicyRepositoryLayer } from "./bot-policy.repository.ts";
import { PgTestLayer } from "./testing/pg-test.ts";

const ana = UserId.make("user-ana");

const ben = UserId.make("user-ben");

const cleo = UserId.make("user-cleo");

const at = (iso: string) => DateTime.makeUnsafe(iso);

const seedUsers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    insert into "users" ("id", "name", "email", "emailVerified")
    values ('user-ana', 'Ana', 'ana@example.com', true),
           ('user-ben', 'Ben', 'ben@example.com', true),
           ('user-cleo', 'Cleo', 'cleo@example.com', true)
  `;
});

const BotPolicyStoreOnPostgres = BotPolicyRepositoryLayer.pipe(
  Layer.provideMerge(Layer.effectDiscard(seedUsers).pipe(Layer.provideMerge(PgTestLayer))),
);

describe("BotPolicyStore on Postgres", () => {
  layer(BotPolicyStoreOnPostgres, { excludeTestServices: true })((it) => {
    it.effect("returns only the Members who chose a Bot Policy", () =>
      Effect.gen(function* () {
        const store = yield* BotPolicyStore;

        yield* store.set(ana, Option.some("organized_by_me"), at("2026-12-01T09:00:00.000Z"));
        yield* store.set(ben, Option.some("none"), at("2026-12-01T09:00:00.000Z"));

        const policies = yield* store.of([ana, ben, cleo]);
        const onlyAna = yield* store.of([ana]);
        const nobody = yield* store.of([]);

        assert.deepStrictEqual(
          [ana, ben, cleo].map((userId) => policies.get(userId)),
          ["organized_by_me", "none", undefined],
        );
        assert.strictEqual(policies.size, 2);
        assert.deepStrictEqual([...onlyAna], [[ana, "organized_by_me"]]);
        assert.strictEqual(nobody.size, 0);
      }),
    );

    it.effect("replaces a Bot Policy and returns to the Default when it is cleared", () =>
      Effect.gen(function* () {
        const store = yield* BotPolicyStore;

        yield* store.set(cleo, Option.some("none"), at("2026-12-02T09:00:00.000Z"));
        yield* store.set(cleo, Option.some("all"), at("2026-12-02T10:00:00.000Z"));
        const replaced = yield* store.of([cleo]);

        yield* store.set(cleo, Option.none(), at("2026-12-02T11:00:00.000Z"));
        yield* store.set(cleo, Option.none(), at("2026-12-02T12:00:00.000Z"));
        const cleared = yield* store.of([cleo]);

        assert.deepStrictEqual([...replaced], [[cleo, "all"]]);
        assert.strictEqual(cleared.size, 0);
      }),
    );
  });
});

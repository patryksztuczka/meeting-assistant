import { NodeServices } from "@effect/platform-node";
import { PgClient } from "@effect/sql-pg";
import { sqlFileMigrations } from "@meeting-assistant/database";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { Context, Effect, Layer, Redacted } from "effect";
import { Migrator, SqlClient } from "effect/sql";

const POSTGRES_IMAGE = "postgres:17-alpine";

const startPostgres = Effect.acquireRelease(
  Effect.promise(() => new PostgreSqlContainer(POSTGRES_IMAGE).start()),
  (container) => Effect.promise(() => container.stop()),
);

export class TestDatabase extends Context.Service<TestDatabase, { readonly url: string }>()(
  "meeting-assistant/api/testing/TestDatabase",
) {}

const PgClientOnContainerLayer = Layer.unwrap(
  Effect.map(startPostgres, (container) => {
    const url = container.getConnectionUri();

    return PgClient.layer({ url: Redacted.make(url) }).pipe(
      Layer.merge(Layer.succeed(TestDatabase, { url })),
    );
  }),
);

const MigrationsLayer = Layer.effectDiscard(Migrator.make({})({ loader: sqlFileMigrations })).pipe(
  Layer.provide(NodeServices.layer),
);

export interface SeededUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

export const seedUsers = (users: ReadonlyArray<SeededUser>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* Effect.forEach(
      users,
      ({ id, name, email }) => sql`
        insert into "users" ("id", "name", "email", "emailVerified")
        values (${id}, ${name}, ${email}, true)
      `,
      { discard: true },
    );
  });

export const seedMembers = (users: ReadonlyArray<SeededUser>, joinedAt: Date) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* Effect.forEach(
      users,
      ({ id, name, email }) => sql`
        insert into "members" ${sql.insert({ userId: id, name, email, addresses: [email], joinedAt })}
      `,
      { discard: true },
    );
  });

export const PgTestLayer = MigrationsLayer.pipe(Layer.provideMerge(PgClientOnContainerLayer));

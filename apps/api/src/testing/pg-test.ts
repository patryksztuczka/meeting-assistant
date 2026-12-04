import { NodeServices } from "@effect/platform-node";
import { PgClient } from "@effect/sql-pg";
import { sqlFileMigrations } from "@meeting-assistant/database";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { Effect, Layer, Redacted } from "effect";
import { Migrator, SqlClient } from "effect/sql";

const POSTGRES_IMAGE = "postgres:17-alpine";

const startPostgres = Effect.acquireRelease(
  Effect.promise(() => new PostgreSqlContainer(POSTGRES_IMAGE).start()),
  (container) => Effect.promise(() => container.stop()),
);

const PgClientOnContainerLayer = Layer.unwrap(
  Effect.map(startPostgres, (container) =>
    PgClient.layer({ url: Redacted.make(container.getConnectionUri()) }),
  ),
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

export const PgTestLayer = MigrationsLayer.pipe(Layer.provideMerge(PgClientOnContainerLayer));

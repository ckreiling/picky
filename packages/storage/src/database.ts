import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-bun";
import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { CrateStoreLayer } from "./crate-store.ts";
import { ListenerStoreLayer } from "./listener-store.ts";
import { migrations, SCHEMA_VERSION } from "./migrations.ts";

export class DatabaseTooNew extends Schema.TaggedError<DatabaseTooNew, { readonly brand: unique symbol }>()(
  "DatabaseTooNew",
  { found: Schema.Int, supported: Schema.Int },
) {
  override get message() {
    return `The database has schema version ${this.found}, but this Picky knows only ${this.supported}. Update Picky before starting it.`;
  }
}

const MigratorLayer = SqliteMigrator.layer({ loader: SqliteMigrator.fromRecord(migrations) });

/** Refuses a database a newer Picky wrote, instead of guessing at its shape. */
const VersionGuard = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql`SELECT max(migration_id) AS found FROM effect_sql_migrations`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ found: Schema.Int })))),
    );
    if (row !== undefined && row.found > SCHEMA_VERSION) {
      return yield* new DatabaseTooNew({ found: row.found, supported: SCHEMA_VERSION });
    }
  }),
);

/**
 * Opens, migrates and closes one database file. Only the service builds this;
 * commands go through the service, which keeps it the single writer.
 */
export const layerCrateDatabase = (filename: string) =>
  Layer.merge(CrateStoreLayer, ListenerStoreLayer).pipe(
    Layer.provide(VersionGuard),
    Layer.provide(MigratorLayer),
    Layer.provide(SqliteClient.layer({ filename, foreignKeys: true })),
  );

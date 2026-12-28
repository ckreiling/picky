import { Database } from "bun:sqlite";
import { Effect, Schema } from "effect";

export class DataDirectoryInUse extends Schema.TaggedError<
  DataDirectoryInUse,
  { readonly brand: unique symbol }
>()("DataDirectoryInUse", { directory: Schema.String }) {
  override get message() {
    return `Another Picky service is already using ${this.directory}. Stop it, or choose another --data-dir.`;
  }
}

/**
 * Holds the data directory for this process until the scope closes.
 *
 * The lock is an open exclusive transaction on its own small database, so the
 * operating system drops it when the process dies. No stale file can block the
 * next start.
 */
export const holdDataDirectory = (directory: string) =>
  Effect.acquireRelease(
    Effect.try({
      try: () => {
        const database = new Database(`${directory}/service.lock`, { create: true });
        try {
          database.run("PRAGMA busy_timeout = 0");
          database.run("BEGIN EXCLUSIVE");
          return database;
        } catch (cause) {
          database.close();
          throw cause;
        }
      },
      catch: () => new DataDirectoryInUse({ directory }),
    }),
    (database) => Effect.sync(() => database.close()),
  );

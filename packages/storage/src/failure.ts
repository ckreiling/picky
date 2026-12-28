import { StorageFailed } from "@picky/contracts";
import { Effect, Predicate, Schema } from "effect";
import type { SqlError } from "effect/sql";
import { isSqlError } from "effect/sql/SqlError";

type StorageCause = Schema.SchemaError | SqlError.SqlError;

const isStorageCause = Predicate.or(Schema.isSchemaError, isSqlError);

const isOwnFailure = <E>(error: E): error is Exclude<E, StorageCause> => !isStorageCause(error);

/** Logs what went wrong and keeps it out of the failure callers see. */
export const storageFailed =
  (operation: string) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, Exclude<E, StorageCause> | StorageFailed, R> =>
    self.pipe(
      Effect.tapError((error) =>
        isStorageCause(error) ? Effect.logError(`Could not ${operation}`, error) : Effect.void,
      ),
      Effect.mapError((error) => (isOwnFailure(error) ? error : new StorageFailed({ operation }))),
    );

export const decodeRows = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  Schema.decodeUnknownEffect(Schema.Array(schema));

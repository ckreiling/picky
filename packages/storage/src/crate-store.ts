import {
  AlbumKey,
  Release,
  Sleeve,
  SleeveNotCurrent,
  StorageFailed,
  Verdict,
  type Vote,
  VoteId,
  VoteNotLatest,
} from "@picky/contracts";
import { CrateStore } from "@picky/core";
import { DateTime, Effect, Layer, Predicate, Schema } from "effect";
import { SqlClient, type SqlError } from "effect/sql";
import { isSqlError } from "effect/sql/SqlError";

import { SCHEMA_VERSION } from "./migrations.ts";

const RECENT_VOTES = 6;

const SleeveRow = Schema.Struct({
  albumKey: AlbumKey,
  release: Schema.fromJsonString(Release),
  note: Schema.String,
  evidence: Schema.fromJsonString(Sleeve.fields.evidence),
});

const VoteRow = Schema.Struct({
  voteId: VoteId,
  albumKey: AlbumKey,
  release: Schema.fromJsonString(Release),
  verdict: Verdict,
  castAt: Schema.DateTimeUtcFromString,
});

const CountsRow = Schema.Struct({ remaining: Schema.Int, total: Schema.Int });

const TalliesRow = Schema.Struct({ liked: Schema.Int, passed: Schema.Int });

const toVote = ({ release, ...row }: typeof VoteRow.Type): Vote => ({
  ...row,
  artist: release.artist,
  title: release.title,
});

type StorageCause = Schema.SchemaError | SqlError.SqlError;

const isStorageCause = Predicate.or(Schema.isSchemaError, isSqlError);

const isOwnFailure = <E>(error: E): error is Exclude<E, StorageCause> => !isStorageCause(error);

/** Logs what went wrong and keeps it out of the failure callers see. */
const storageFailed =
  (operation: string) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, Exclude<E, StorageCause> | StorageFailed, R> =>
    self.pipe(
      Effect.tapError((error) =>
        isStorageCause(error) ? Effect.logError(`Could not ${operation}`, error) : Effect.void,
      ),
      Effect.mapError((error) => (isOwnFailure(error) ? error : new StorageFailed({ operation }))),
    );

const decodeRows = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  Schema.decodeUnknownEffect(Schema.Array(schema));

const makeCrateStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const front = sql`
    SELECT album_key AS "albumKey", release, note, evidence FROM sleeves
    WHERE NOT EXISTS (
      SELECT 1 FROM votes WHERE votes.album_key = sleeves.album_key AND retracted_at IS NULL
    )
    ORDER BY position LIMIT 1
  `.pipe(
    Effect.flatMap(decodeRows(SleeveRow)),
    Effect.map(([sleeve]) => sleeve ?? null),
  );

  const activeVotes = (limit: number) =>
    sql`
      SELECT vote_id AS "voteId", votes.album_key AS "albumKey", release, verdict, cast_at AS "castAt"
      FROM votes JOIN sleeves ON sleeves.album_key = votes.album_key
      WHERE retracted_at IS NULL ORDER BY vote_id DESC LIMIT ${limit}
    `.pipe(Effect.flatMap(decodeRows(VoteRow)));

  const activeVoteFor = (albumKey: AlbumKey) =>
    sql`
      SELECT vote_id AS "voteId", votes.album_key AS "albumKey", release, verdict, cast_at AS "castAt"
      FROM votes JOIN sleeves ON sleeves.album_key = votes.album_key
      WHERE retracted_at IS NULL AND votes.album_key = ${albumKey}
    `.pipe(
      Effect.flatMap(decodeRows(VoteRow)),
      Effect.map(([vote]) => vote),
    );

  const current = Effect.gen(function* () {
    const sleeve = yield* front;
    const [counts] = yield* sql`
      SELECT count(*) AS total,
        count(*) - (SELECT count(*) FROM votes WHERE retracted_at IS NULL) AS remaining
      FROM sleeves
    `.pipe(Effect.flatMap(decodeRows(CountsRow)));
    return { sleeve, remaining: counts?.remaining ?? 0, total: counts?.total ?? 0 };
  }).pipe(
    // One transaction, so the sleeve and the counts describe the same moment.
    sql.withTransaction,
    storageFailed("read the crate"),
    Effect.withSpan("CrateStore.current"),
  );

  const stock = Effect.fn("CrateStore.stock")(
    function* (sleeves: ReadonlyArray<Sleeve>) {
      const addedAt = DateTime.formatIso(yield* DateTime.now);
      const added = yield* Effect.forEach(
        sleeves,
        Effect.fnUntraced(function* (sleeve) {
          const row = yield* Schema.encodeEffect(SleeveRow)(sleeve);
          return yield* sql`
            INSERT INTO sleeves (album_key, release, note, evidence, added_at)
            VALUES (${row.albumKey}, ${row.release}, ${row.note}, ${row.evidence}, ${addedAt})
            ON CONFLICT (album_key) DO NOTHING RETURNING position
          `;
        }),
      );
      return added.flat().length;
    },
    sql.withTransaction,
    storageFailed("stock the crate"),
  );

  const castVote = Effect.fn("CrateStore.castVote")(
    function* (albumKey: AlbumKey, verdict: Verdict) {
      const existing = yield* activeVoteFor(albumKey);
      if (existing?.verdict === verdict) {
        return toVote(existing);
      }
      const sleeve = yield* front;
      if (sleeve?.albumKey !== albumKey) {
        return yield* new SleeveNotCurrent({ albumKey });
      }
      const castAt = yield* DateTime.now;
      const rows = yield* sql`
        INSERT INTO votes (album_key, verdict, cast_at)
        VALUES (${albumKey}, ${verdict}, ${DateTime.formatIso(castAt)})
        RETURNING vote_id AS "voteId"
      `.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ voteId: VoteId })]))));
      return toVote({ voteId: rows[0].voteId, albumKey, release: sleeve.release, verdict, castAt });
    },
    sql.withTransaction,
    storageFailed("save the vote"),
  );

  const undoVote = Effect.fn("CrateStore.undoVote")(
    function* (voteId: VoteId) {
      const [target] = yield* sql`
        SELECT album_key AS "albumKey", retracted_at AS "retractedAt" FROM votes WHERE vote_id = ${voteId}
      `.pipe(
        Effect.flatMap(
          decodeRows(Schema.Struct({ albumKey: AlbumKey, retractedAt: Schema.NullOr(Schema.String) })),
        ),
      );
      if (target === undefined) {
        return yield* new VoteNotLatest({ voteId });
      }
      if (target.retractedAt !== null) {
        return { albumKey: target.albumKey };
      }
      const [latest] = yield* activeVotes(1);
      if (latest?.voteId !== voteId) {
        return yield* new VoteNotLatest({ voteId });
      }
      yield* sql`
        UPDATE votes SET retracted_at = ${DateTime.formatIso(yield* DateTime.now)} WHERE vote_id = ${voteId}
      `;
      return { albumKey: target.albumKey };
    },
    sql.withTransaction,
    storageFailed("undo the vote"),
  );

  const history = Effect.gen(function* () {
    const [tallies] = yield* sql`
      SELECT count(*) FILTER (WHERE verdict = 'like') AS liked,
        count(*) FILTER (WHERE verdict = 'pass') AS passed
      FROM votes WHERE retracted_at IS NULL
    `.pipe(Effect.flatMap(decodeRows(TalliesRow)));
    const recent = yield* activeVotes(RECENT_VOTES);
    return { liked: tallies?.liked ?? 0, passed: tallies?.passed ?? 0, recent: recent.map(toVote) };
  }).pipe(sql.withTransaction, storageFailed("read the votes"), Effect.withSpan("CrateStore.history"));

  return CrateStore.of({ schemaVersion: SCHEMA_VERSION, current, stock, castVote, undoVote, history });
});

/** The crate over whichever SQLite client is provided. */
export const CrateStoreLayer = Layer.effect(CrateStore, makeCrateStore);

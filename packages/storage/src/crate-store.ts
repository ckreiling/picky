import {
  AlbumKey,
  Lane,
  type Like,
  Release,
  Sleeve,
  SleeveGone,
  SleeveNotCurrent,
  ThreadRef,
  Verdict,
  type Vote,
  VoteId,
  VoteNotLatest,
} from "@picky/contracts";
import { CrateStore, type Pick, type Rewritten } from "@picky/core";
import { DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { decodeRows, storageFailed } from "./failure.ts";
import { SCHEMA_VERSION } from "./migrations.ts";

const RECENT_VOTES = 6;

export const SleeveRow = Schema.Struct({
  albumKey: AlbumKey,
  release: Schema.fromJsonString(Release),
  note: Schema.String,
  evidence: Schema.fromJsonString(Sleeve.fields.evidence),
  lane: Lane,
});

// The defaults are for rows from before these keys existed.
export const Origin = Schema.Struct({
  lane: Lane,
  query: Schema.String,
  seeds: Schema.Array(AlbumKey),
  score: Schema.Finite,
  direction: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  thread: Schema.NullOr(ThreadRef).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  own: Schema.NullOr(Schema.Struct({ note: Schema.String, evidence: Schema.Array(Schema.String) })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  byMeaning: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  meantFor: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
});

const LikeRow = Schema.Struct({
  ...SleeveRow.fields,
  voteId: VoteId,
  likedAt: Schema.DateTimeUtcFromString,
});

const DatedRow = Schema.Struct({
  ...SleeveRow.fields,
  voteId: VoteId,
  origin: Schema.NullOr(Schema.fromJsonString(Origin)),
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

const makeCrateStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  /** The records without a vote, in crate order. */
  const waiting = (limit: number) =>
    sql`
      SELECT album_key AS "albumKey", release, note, evidence, lane FROM sleeves
      WHERE removed_at IS NULL AND NOT EXISTS (
        SELECT 1 FROM votes WHERE votes.album_key = sleeves.album_key AND retracted_at IS NULL
      )
      ORDER BY rank, position LIMIT ${limit}
    `.pipe(Effect.flatMap(decodeRows(SleeveRow)));

  const front = waiting(1).pipe(Effect.map(([sleeve]) => sleeve ?? null));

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

  /** Takes waiting records out of the crate. One that ever had a vote is only hidden, for its history. */
  const takeOut = Effect.fnUntraced(function* (albumKeys: ReadonlyArray<AlbumKey>) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* Effect.forEach(
      albumKeys,
      Effect.fnUntraced(function* (albumKey) {
        yield* sql`UPDATE sleeves SET removed_at = ${now} WHERE album_key = ${albumKey}`;
        yield* sql`
          DELETE FROM sleeves WHERE album_key = ${albumKey}
            AND NOT EXISTS (SELECT 1 FROM votes WHERE votes.album_key = sleeves.album_key)
        `;
      }),
      { discard: true },
    );
  });

  /** The waiting records whose note relies on this one. */
  const groundedOn = (seed: AlbumKey) =>
    sql`
      SELECT album_key AS "albumKey" FROM sleeves
      WHERE origin IS NOT NULL AND removed_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM votes WHERE votes.album_key = sleeves.album_key AND retracted_at IS NULL
        )
        AND EXISTS (SELECT 1 FROM json_each(origin, '$.seeds') WHERE value = ${seed})
    `.pipe(
      Effect.flatMap(decodeRows(Schema.Struct({ albumKey: AlbumKey }))),
      Effect.map((rows) => rows.map(({ albumKey }) => albumKey)),
    );

  const current = Effect.gen(function* () {
    const [sleeve = null] = yield* waiting(1);
    const [counts] = yield* sql`
      SELECT count(*) AS total,
        count(*) - (SELECT count(*) FROM votes WHERE retracted_at IS NULL) AS remaining
      FROM sleeves WHERE removed_at IS NULL
    `.pipe(Effect.flatMap(decodeRows(CountsRow)));
    return {
      sleeve,
      remaining: counts?.remaining ?? 0,
      total: counts?.total ?? 0,
    };
  }).pipe(
    // One transaction, so the sleeve and the counts describe the same moment.
    sql.withTransaction,
    storageFailed("read the crate"),
    Effect.withSpan("CrateStore.current"),
  );

  const stock = Effect.fn("CrateStore.stock")(
    function* (picks: ReadonlyArray<Pick>) {
      const addedAt = DateTime.formatIso(yield* DateTime.now);
      const added = yield* Effect.forEach(
        picks,
        Effect.fnUntraced(function* ({ origin, sleeve }) {
          const row = yield* Schema.encodeEffect(SleeveRow)(sleeve);
          const from = yield* Schema.encodeEffect(Schema.fromJsonString(Origin))(origin);
          return yield* sql`
            INSERT INTO sleeves (album_key, release, note, evidence, lane, origin, added_at, rank)
            VALUES (
              ${row.albumKey}, ${row.release}, ${row.note}, ${row.evidence}, ${row.lane}, ${from}, ${addedAt},
              (SELECT coalesce(max(rank), 0) + 1 FROM sleeves)
            )
            ON CONFLICT (album_key) DO UPDATE SET
              release = excluded.release, note = excluded.note, evidence = excluded.evidence,
              lane = excluded.lane, origin = excluded.origin, added_at = excluded.added_at,
              rank = excluded.rank, removed_at = NULL, aside_at = NULL
            WHERE removed_at IS NOT NULL
            RETURNING album_key AS "albumKey"
          `.pipe(Effect.flatMap(decodeRows(Schema.Struct({ albumKey: AlbumKey }))));
        }),
      );
      return added.flat().map(({ albumKey }) => albumKey);
    },
    sql.withTransaction,
    storageFailed("stock the crate"),
  );

  const rewrite = Effect.fnUntraced(function* ({ albumKey, evidence, found, lane, note }: Rewritten) {
    const facts = yield* Schema.encodeEffect(SleeveRow.fields.evidence)(evidence);
    // What an older version did not keep, or kept only in the note that goes now, is kept from here on.
    const origin = yield* Schema.encodeEffect(Schema.fromJsonString(Origin))({ ...found, score: 0 });
    yield* sql`
      UPDATE sleeves SET note = ${note}, evidence = ${facts}, lane = ${lane},
        origin = json_set(${origin}, '$.score', coalesce(json_extract(origin, '$.score'), 0))
      WHERE album_key = ${albumKey}
    `;
  });

  const dated = sql`
    SELECT vote_id AS "voteId", sleeves.album_key AS "albumKey", release, note, evidence, lane, origin
    FROM votes JOIN sleeves ON sleeves.album_key = votes.album_key
    WHERE is_dated = 1 AND retracted_at IS NULL AND verdict = 'like' ORDER BY vote_id
  `.pipe(
    Effect.flatMap(decodeRows(DatedRow)),
    Effect.map((rows) => rows.map((row) => ({ ...row, isAside: false }))),
    storageFailed("read the likes"),
    Effect.withSpan("CrateStore.dated"),
  );

  const correct = Effect.fn("CrateStore.correct")(
    function* (notes: ReadonlyArray<Rewritten>) {
      yield* Effect.forEach(notes, rewrite, { discard: true });
      yield* sql`UPDATE sleeves SET is_dated = 0`;
    },
    sql.withTransaction,
    storageFailed("bring the likes up to date"),
  );

  const arrange = Effect.fn("CrateStore.arrange")(
    function* (
      order: ReadonlyArray<AlbumKey>,
      remove: ReadonlyArray<AlbumKey>,
      notes: ReadonlyArray<Rewritten>,
    ) {
      // Read again here: a vote may have moved the crate on since the caller looked.
      const [current, ...rest] = yield* waiting(-1);
      if (current === undefined) return;
      const open = new Set([current, ...rest].map(({ albumKey }) => albumKey));
      yield* Effect.forEach(
        notes.filter(({ albumKey }) => open.has(albumKey)),
        rewrite,
        { discard: true },
      );
      const movable = new Set(rest.map(({ albumKey }) => albumKey));
      yield* takeOut(remove.filter((albumKey) => movable.delete(albumKey)));
      // Undo brings back the record with the lowest rank, so every rank given
      // here is above the current record's, and all judged ones are below it.
      const listed = order.filter((albumKey) => movable.delete(albumKey));
      const unlisted = rest.map(({ albumKey }) => albumKey).filter((albumKey) => movable.has(albumKey));
      const [base] = yield* sql`SELECT rank FROM sleeves WHERE album_key = ${current.albumKey}`.pipe(
        Effect.flatMap(decodeRows(Schema.Struct({ rank: Schema.Int }))),
      );
      yield* Effect.forEach(
        [...listed, ...unlisted],
        (albumKey, index) =>
          sql`UPDATE sleeves SET rank = ${(base?.rank ?? 0) + index + 1} WHERE album_key = ${albumKey}`,
      );
    },
    sql.withTransaction,
    storageFailed("sort the crate"),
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

  const setAside = Effect.fn("CrateStore.setAside")(
    function* (albumKey: AlbumKey, next?: AlbumKey) {
      const sleeve = yield* front;
      if (sleeve?.albumKey !== albumKey) return yield* new SleeveNotCurrent({ albumKey });
      // It is where it was asked to be, so nothing makes way.
      if (next === albumKey) return { albumKey };
      if (next !== undefined) {
        // It takes the place of the front record. Without it nothing moves: the listener chose that one.
        const [chosen] = yield* sql`
          UPDATE sleeves SET aside_at = NULL, rank = (SELECT rank FROM sleeves WHERE album_key = ${albumKey})
          WHERE album_key = ${next} AND removed_at IS NULL AND NOT EXISTS (
            SELECT 1 FROM votes WHERE votes.album_key = sleeves.album_key AND retracted_at IS NULL
          )
          RETURNING album_key AS "albumKey"
        `.pipe(Effect.flatMap(decodeRows(Schema.Struct({ albumKey: AlbumKey }))));
        if (chosen === undefined) return yield* new SleeveGone({ albumKey: next });
      }
      yield* sql`
        UPDATE sleeves SET aside_at = ${DateTime.formatIso(yield* DateTime.now)},
          rank = (SELECT max(rank) + 1 FROM sleeves)
        WHERE album_key = ${albumKey}
      `;
      return { albumKey };
    },
    sql.withTransaction,
    storageFailed("set the record aside"),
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
      // In the same transaction, so no crash leaves a pick that says "you liked" about this record.
      yield* takeOut(yield* groundedOn(target.albumKey));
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

  const likes = sql`
    SELECT vote_id AS "voteId", cast_at AS "likedAt",
      sleeves.album_key AS "albumKey", release, note, evidence, lane
    FROM votes JOIN sleeves ON sleeves.album_key = votes.album_key
    WHERE retracted_at IS NULL AND verdict = 'like' ORDER BY vote_id DESC
  `.pipe(
    Effect.flatMap(decodeRows(LikeRow)),
    Effect.map((rows) => rows.map(({ likedAt, voteId, ...sleeve }): Like => ({ voteId, likedAt, sleeve }))),
    storageFailed("read the likes"),
    Effect.withSpan("CrateStore.likes"),
  );

  return CrateStore.of({
    schemaVersion: SCHEMA_VERSION,
    current,
    stock,
    arrange,
    dated,
    correct,
    castVote,
    setAside,
    undoVote,
    history,
    likes,
  });
});

/** The crate over whichever SQLite client is provided. */
export const CrateStoreLayer = Layer.effect(CrateStore, makeCrateStore);

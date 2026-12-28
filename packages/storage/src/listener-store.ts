import {
  AlbumKey,
  CRATE_VOTES,
  DigReport,
  type Direction,
  DirectionScope,
  DirectionText,
  EarlierDirection,
  Reading,
  Release,
  type Stance,
  Stance as StanceSchema,
  ThreadKind,
  type ThreadRef,
  Verdict,
  VoteId,
} from "@picky/contracts";
import { ListenerStore, nameIdOf, type OwnedRecord, readDirection, settleStances } from "@picky/core";
import { Array, DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Origin, SleeveRow } from "./crate-store.ts";
import { decodeRows, storageFailed } from "./failure.ts";

const MOST_EARLIER = 40;

const JudgedRow = Schema.Struct({
  voteId: VoteId,
  albumKey: AlbumKey,
  verdict: Verdict,
  release: Schema.fromJsonString(Release),
});

const WaitingRow = Schema.Struct({
  ...SleeveRow.fields,
  origin: Schema.NullOr(Schema.fromJsonString(Origin)),
  asideAt: Schema.NullOr(Schema.String),
});

const DigRow = Schema.Struct({
  ...DigReport.fields,
  meaning: Schema.NullOr(Schema.fromJsonString(DigReport.fields.meaning)),
});

const StanceRow = Schema.Struct({
  id: Schema.String,
  kind: ThreadKind,
  name: Schema.String,
  stance: StanceSchema,
});

const DirectionRow = Schema.Struct({
  text: DirectionText,
  scope: DirectionScope,
  reading: Schema.fromJsonString(Reading),
  votesSince: Schema.Int,
});

const OwnedRow = Schema.Struct({
  releaseId: Schema.Int,
  artist: Schema.String,
  title: Schema.String,
  label: Schema.NullOr(Schema.String),
});

const CountRow = Schema.Struct({ count: Schema.Int });

const toDirection = ({ scope, text, votesSince }: typeof DirectionRow.Type): Direction | null => {
  // Read again from the words: an older version may have understood them less well.
  const reading = readDirection(text);
  if (scope === "lasting") return { text, scope, reading, votesLeft: null };
  const votesLeft = CRATE_VOTES - votesSince;
  return votesLeft > 0 ? { text, scope, reading, votesLeft } : null;
};

const count = (row: typeof CountRow.Type | undefined) => row?.count ?? 0;

const makeListenerStore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const listener = Effect.gen(function* () {
    const votes = yield* sql`
      SELECT vote_id AS "voteId", votes.album_key AS "albumKey", verdict, release
      FROM votes JOIN sleeves ON sleeves.album_key = votes.album_key
      WHERE retracted_at IS NULL ORDER BY vote_id DESC
    `.pipe(Effect.flatMap(decodeRows(JudgedRow)));
    const waiting = yield* sql`
      SELECT album_key AS "albumKey", release, note, evidence, lane, origin, aside_at AS "asideAt"
      FROM sleeves
      WHERE removed_at IS NULL AND NOT EXISTS (
        SELECT 1 FROM votes WHERE votes.album_key = sleeves.album_key AND retracted_at IS NULL
      )
      ORDER BY rank, position
    `.pipe(Effect.flatMap(decodeRows(WaitingRow)));
    const [grounded] = yield* sql`
      SELECT count(*) AS count FROM sleeves
      WHERE removed_at IS NULL AND json_array_length(origin, '$.seeds') > 0 AND NOT EXISTS (
        SELECT 1 FROM votes WHERE votes.album_key = sleeves.album_key AND retracted_at IS NULL
      )
    `.pipe(Effect.flatMap(decodeRows(CountRow)));
    const stances = yield* sql`
      SELECT thread_id AS id, kind, name, stance FROM stances ORDER BY set_at DESC, thread_id
    `.pipe(Effect.flatMap(decodeRows(StanceRow)));
    // Votes taken back do not use up a direction.
    const [direction] = yield* sql`
      SELECT text, scope, reading, votes_used + (
        SELECT count(*) FROM votes WHERE vote_id > after_vote_id AND retracted_at IS NULL
      ) AS "votesSince"
      FROM directions WHERE cleared_at IS NULL ORDER BY direction_id DESC LIMIT 1
    `.pipe(Effect.flatMap(decodeRows(DirectionRow)));
    const owned = yield* sql`SELECT release_id AS "releaseId", artist, title, label FROM owned`.pipe(
      Effect.flatMap(decodeRows(OwnedRow)),
    );
    const [digs] = yield* sql`SELECT count(*) AS count FROM digs`.pipe(Effect.flatMap(decodeRows(CountRow)));
    return {
      votes,
      waiting: waiting.map(({ albumKey, asideAt, evidence, lane, note, origin, release }) => ({
        albumKey,
        release,
        note,
        evidence,
        lane,
        origin,
        isAside: asideAt !== null,
      })),
      grounded: count(grounded),
      stances: settleStances(
        stances.map(({ stance, ...thread }) => ({ thread, stance })),
        votes,
      ),
      direction: direction === undefined ? null : toDirection(direction),
      owned,
      digs: count(digs),
    };
  }).pipe(
    // One transaction, so a dig reasons about one moment.
    sql.withTransaction,
    storageFailed("read your taste"),
    Effect.withSpan("ListenerStore.listener"),
  );

  const setStance = Effect.fn("ListenerStore.setStance")(
    function* (thread: ThreadRef, stance: Stance) {
      // Older versions kept what was said about an artist or a label under its name.
      // When a like shows which one was meant, the choice moves there, so this one cannot take its place.
      const { votes } = yield* listener;
      const kept = yield* sql`
      SELECT thread_id AS id, kind, name, stance FROM stances WHERE thread_id = ${nameIdOf(thread)}
    `.pipe(Effect.flatMap(decodeRows(StanceRow)));
      for (const { stance: said, ...written } of kept) {
        const [settled] = settleStances([{ thread: written, stance: said }], votes);
        if (settled === undefined || settled.thread.id === written.id) continue;
        yield* sql`UPDATE OR IGNORE stances SET thread_id = ${settled.thread.id} WHERE thread_id = ${written.id}`;
      }
      yield* sql`DELETE FROM stances WHERE thread_id = ${nameIdOf(thread)}`;
      if (stance === "auto") {
        yield* sql`DELETE FROM stances WHERE thread_id = ${thread.id}`;
        return;
      }
      const setAt = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
      INSERT INTO stances (thread_id, kind, name, stance, set_at)
      VALUES (${thread.id}, ${thread.kind}, ${thread.name}, ${stance}, ${setAt})
      ON CONFLICT (thread_id) DO UPDATE SET stance = excluded.stance, set_at = excluded.set_at
    `;
    },
    sql.withTransaction,
    storageFailed("save that choice"),
  );

  const steer = Effect.fn("ListenerStore.steer")(
    function* (
      direction: {
        readonly text: string;
        readonly scope: DirectionScope;
        readonly reading: Reading;
        readonly votesLeft?: number;
      } | null,
    ) {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`UPDATE directions SET cleared_at = ${now} WHERE cleared_at IS NULL`;
      if (direction === null) return;
      const reading = yield* Schema.encodeEffect(Schema.fromJsonString(Reading))(direction.reading);
      const used = direction.votesLeft === undefined ? 0 : CRATE_VOTES - direction.votesLeft;
      // A direction that is put back starts before the votes it had already used,
      // so taking one of those back gives it a vote again.
      yield* sql`
        INSERT INTO directions (text, scope, reading, after_vote_id, set_at, votes_used)
        VALUES (
          ${direction.text}, ${direction.scope}, ${reading},
          coalesce((
            SELECT vote_id FROM votes WHERE retracted_at IS NULL ORDER BY vote_id DESC LIMIT 1 OFFSET ${used}
          ), 0), ${now},
          max(0, ${used} - (SELECT count(*) FROM votes WHERE retracted_at IS NULL))
        )
      `;
    },
    sql.withTransaction,
    storageFailed("save the direction"),
  );

  const replaceOwned = Effect.fn("ListenerStore.replaceOwned")(
    function* (records: ReadonlyArray<OwnedRecord>) {
      const [before] = yield* sql`SELECT count(*) AS count FROM owned`.pipe(
        Effect.flatMap(decodeRows(CountRow)),
      );
      yield* sql`DELETE FROM owned`;
      yield* Effect.forEach(
        records,
        ({ artist, label, releaseId, title }) =>
          sql`INSERT INTO owned (release_id, artist, title, label) VALUES (${releaseId}, ${artist}, ${title}, ${label})`,
        { discard: true },
      );
      return count(before);
    },
    // All or nothing: a failed import keeps the earlier list.
    sql.withTransaction,
    storageFailed("save your collection"),
  );

  const logDig = Effect.fn("ListenerStore.logDig")(function* (report: DigReport) {
    const row = yield* Schema.encodeEffect(DigRow)(report);
    yield* sql`
      INSERT INTO digs (finished_at, looked, added, problem, meaning)
      VALUES (${row.finishedAt}, ${row.looked}, ${row.added}, ${row.problem}, ${row.meaning})
    `;
  }, storageFailed("log the dig"));

  const lastDig = sql`
    SELECT finished_at AS "finishedAt", looked, added, problem, meaning
    FROM digs ORDER BY dig_id DESC LIMIT 1
  `.pipe(
    Effect.flatMap(decodeRows(DigRow)),
    Effect.map(([report]) => report ?? null),
    storageFailed("read the last dig"),
  );

  // SQLite takes the other columns from the row with the highest id of each group.
  const earlierDirections = sql`
    SELECT text, scope, max(direction_id) AS latest FROM directions
    GROUP BY text ORDER BY latest DESC LIMIT ${MOST_EARLIER}
  `.pipe(
    Effect.flatMap(decodeRows(EarlierDirection)),
    // SQLite only knows the capitals of ASCII.
    Effect.map((rows) => Array.dedupeWith(rows, (a, b) => a.text.toLowerCase() === b.text.toLowerCase())),
    storageFailed("read your earlier directions"),
    Effect.withSpan("ListenerStore.earlierDirections"),
  );

  return ListenerStore.of({
    listener,
    setStance,
    steer,
    earlierDirections,
    replaceOwned,
    logDig,
    lastDig,
  });
});

/** What the listener said, over whichever SQLite client is provided. */
export const ListenerStoreLayer = Layer.effect(ListenerStore, makeListenerStore);

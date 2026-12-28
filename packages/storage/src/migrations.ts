import { Effect } from "effect";
import { SqlClient } from "effect/sql";

// Append only: a released migration is never edited or renumbered.

const createCrateAndVotes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE sleeves (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      album_key TEXT NOT NULL UNIQUE,
      release TEXT NOT NULL CHECK (json_valid(release)),
      note TEXT NOT NULL,
      evidence TEXT NOT NULL CHECK (json_valid(evidence)),
      added_at TEXT NOT NULL
    ) STRICT
  `;
  yield* sql`
    CREATE TABLE votes (
      vote_id INTEGER PRIMARY KEY AUTOINCREMENT,
      album_key TEXT NOT NULL REFERENCES sleeves (album_key),
      verdict TEXT NOT NULL CHECK (verdict IN ('like', 'pass')),
      cast_at TEXT NOT NULL,
      retracted_at TEXT
    ) STRICT
  `;
  // An album has at most one vote that counts. A retried request cannot add another.
  yield* sql`
    CREATE UNIQUE INDEX votes_one_active_per_album ON votes (album_key) WHERE retracted_at IS NULL
  `;
});

export const migrations = {
  "0001_create_crate_and_votes": createCrateAndVotes,
};

export const SCHEMA_VERSION = Object.keys(migrations).length;

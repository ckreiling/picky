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

const addTasteAndDigs = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The place in the crate is now separate from the order of arrival, so it can change.
  yield* sql`ALTER TABLE sleeves ADD COLUMN rank INTEGER NOT NULL DEFAULT 0`;
  yield* sql`UPDATE sleeves SET rank = position`;
  yield* sql`CREATE INDEX sleeves_by_rank ON sleeves (rank)`;
  yield* sql`ALTER TABLE sleeves ADD COLUMN lane TEXT NOT NULL DEFAULT 'start'`;
  yield* sql`ALTER TABLE sleeves ADD COLUMN origin TEXT CHECK (origin IS NULL OR json_valid(origin))`;
  // A record with a vote, even one taken back, is history. It leaves the crate without being deleted.
  yield* sql`ALTER TABLE sleeves ADD COLUMN removed_at TEXT`;
  yield* sql`
    CREATE TABLE stances (
      thread_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      stance TEXT NOT NULL CHECK (stance IN ('more', 'explore', 'less', 'pause')),
      set_at TEXT NOT NULL
    ) STRICT
  `;
  yield* sql`
    CREATE TABLE directions (
      direction_id INTEGER PRIMARY KEY AUTOINCREMENT,
      text TEXT NOT NULL,
      scope TEXT NOT NULL CHECK (scope IN ('crate', 'lasting')),
      reading TEXT NOT NULL CHECK (json_valid(reading)),
      after_vote_id INTEGER NOT NULL,
      set_at TEXT NOT NULL,
      cleared_at TEXT
    ) STRICT
  `;
  yield* sql`
    CREATE TABLE owned (
      release_id INTEGER PRIMARY KEY,
      artist TEXT NOT NULL,
      title TEXT NOT NULL,
      label TEXT
    ) STRICT
  `;
  yield* sql`
    CREATE TABLE digs (
      dig_id INTEGER PRIMARY KEY AUTOINCREMENT,
      finished_at TEXT NOT NULL,
      looked INTEGER NOT NULL,
      added INTEGER NOT NULL,
      problem TEXT
    ) STRICT
  `;
});

const addSetAsideAndMeaning = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // When the listener put a waiting record at the back without judging it.
  yield* sql`ALTER TABLE sleeves ADD COLUMN aside_at TEXT`;
  // The notes so far were written by rules that got some things wrong. The next start writes them again.
  yield* sql`ALTER TABLE sleeves ADD COLUMN is_dated INTEGER NOT NULL DEFAULT 0`;
  yield* sql`UPDATE sleeves SET is_dated = 1`;
  // An earlier direction that comes back has already used up some of its votes.
  yield* sql`ALTER TABLE directions ADD COLUMN votes_used INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE digs ADD COLUMN meaning TEXT CHECK (meaning IS NULL OR json_valid(meaning))`;
});

const correctMoodNotes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // These notes took a word in a title for a mood. The next start writes them again.
  yield* sql`
    UPDATE sleeves SET is_dated = 1
    WHERE evidence LIKE '%A guess at the mood:%'
      OR note LIKE '%The mood is a guess:%' OR note LIKE '%Nothing in the catalog says%'
  `;
});

export const migrations = {
  "0001_create_crate_and_votes": createCrateAndVotes,
  "0002_add_taste_and_digs": addTasteAndDigs,
  "0003_add_set_aside_and_meaning": addSetAsideAndMeaning,
  "0004_correct_mood_notes": correctMoodNotes,
};

export const SCHEMA_VERSION = Object.keys(migrations).length;

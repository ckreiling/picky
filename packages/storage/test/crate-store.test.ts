import { BunServices } from "@effect/platform-bun";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { assert, describe, it } from "@effect/vitest";
import { VoteId } from "@picky/contracts";
import { CrateStore, fixtureSleeves } from "@picky/core";
import { Effect, Exit, FileSystem } from "effect";
import { SqlClient } from "effect/sql";

import {
  DataDirectoryInUse,
  DataDirectoryUnusable,
  holdDataDirectory,
  layerCrateDatabase,
} from "../src/index.ts";

const temporaryDirectory = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  return yield* files.makeTempDirectoryScoped({ prefix: "picky-storage-" });
});

/** Opens the database, runs the body and closes it again, like one service run. */
const session = <A, E>(filename: string, body: Effect.Effect<A, E, CrateStore>) =>
  body.pipe(Effect.provide(layerCrateDatabase(filename)));

const inMemory = <A, E>(body: Effect.Effect<A, E, CrateStore>) => session(":memory:", body);

const [first, second] = fixtureSleeves;
assert(first !== undefined && second !== undefined);

describe("CrateStore", () => {
  it.effect("moves to the next sleeve after a vote and back after an undo", () =>
    inMemory(
      Effect.gen(function* () {
        const store = yield* CrateStore;
        assert.strictEqual(yield* store.stock(fixtureSleeves), fixtureSleeves.length);
        assert.deepStrictEqual((yield* store.current).sleeve, first);

        const vote = yield* store.castVote(first.albumKey, "like");
        const afterVote = yield* store.current;
        assert.deepStrictEqual(afterVote.sleeve, second);
        assert.strictEqual(afterVote.remaining, fixtureSleeves.length - 1);

        yield* store.undoVote(vote.voteId);
        assert.deepStrictEqual((yield* store.current).sleeve, first);
        assert.deepStrictEqual(yield* store.history, { liked: 0, passed: 0, recent: [] });
      }),
    ),
  );

  it.effect("treats a repeated vote or undo as already done", () =>
    inMemory(
      Effect.gen(function* () {
        const store = yield* CrateStore;
        yield* store.stock(fixtureSleeves);
        const vote = yield* store.castVote(first.albumKey, "like");
        assert.strictEqual((yield* store.castVote(first.albumKey, "like")).voteId, vote.voteId);
        assert.strictEqual((yield* store.history).liked, 1);
        yield* store.undoVote(vote.voteId);
        yield* store.undoVote(vote.voteId);
        assert.strictEqual((yield* store.current).remaining, fixtureSleeves.length);
      }),
    ),
  );

  it.effect("refuses a vote that is not for the top sleeve, and an undo that is not the latest", () =>
    inMemory(
      Effect.gen(function* () {
        const store = yield* CrateStore;
        yield* store.stock(fixtureSleeves);
        assert.strictEqual(
          (yield* Effect.flip(store.castVote(second.albumKey, "like")))._tag,
          "SleeveNotCurrent",
        );
        const older = yield* store.castVote(first.albumKey, "like");
        // The opposite verdict on a decided record is a conflict, not a change of mind.
        assert.strictEqual(
          (yield* Effect.flip(store.castVote(first.albumKey, "pass")))._tag,
          "SleeveNotCurrent",
        );
        yield* store.castVote(second.albumKey, "pass");
        assert.strictEqual((yield* Effect.flip(store.undoVote(older.voteId)))._tag, "VoteNotLatest");
        assert.strictEqual((yield* Effect.flip(store.undoVote(VoteId.make(999))))._tag, "VoteNotLatest");
      }),
    ),
  );

  it.effect("counts one vote when the same vote arrives many times at once", () =>
    inMemory(
      Effect.gen(function* () {
        const store = yield* CrateStore;
        yield* store.stock(fixtureSleeves);
        yield* Effect.all(
          Array.from({ length: 12 }, () => store.castVote(first.albumKey, "like")),
          { concurrency: "unbounded" },
        );
        assert.strictEqual((yield* store.history).liked, 1);
      }),
    ),
  );

  it.effect("keeps votes and stock across a close and reopen of the file", () =>
    Effect.gen(function* () {
      const filename = `${yield* temporaryDirectory}/picky.sqlite`;
      yield* session(
        filename,
        Effect.gen(function* () {
          const store = yield* CrateStore;
          yield* store.stock(fixtureSleeves);
          yield* store.castVote(first.albumKey, "like");
        }),
      );
      yield* session(
        filename,
        Effect.gen(function* () {
          const store = yield* CrateStore;
          assert.strictEqual(yield* store.stock(fixtureSleeves), 0);
          assert.deepStrictEqual((yield* store.current).sleeve, second);
          assert.strictEqual((yield* store.history).recent[0]?.title, first.release.title);
        }),
      );
    }).pipe(Effect.provide(BunServices.layer)),
  );

  it.effect("refuses a database written by a newer Picky", () =>
    Effect.gen(function* () {
      const filename = `${yield* temporaryDirectory}/picky.sqlite`;
      yield* session(filename, CrateStore);
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (999, 'from_the_future')`;
      }).pipe(Effect.provide(SqliteClient.layer({ filename })));
      const failure = yield* Effect.flip(session(filename, CrateStore));
      assert.strictEqual(failure._tag, "DatabaseTooNew");
    }).pipe(Effect.provide(BunServices.layer)),
  );
});

describe("holdDataDirectory", () => {
  it.effect("does not blame another service for a folder it cannot write to", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(Effect.scoped(holdDataDirectory("/does/not/exist")));
      assert.instanceOf(failure, DataDirectoryUnusable);
    }),
  );

  it.effect("admits one holder at a time and frees the directory afterwards", () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* holdDataDirectory(directory);
          const rival = yield* Effect.flip(Effect.scoped(holdDataDirectory(directory)));
          assert.instanceOf(rival, DataDirectoryInUse);
        }),
      );
      const next = yield* Effect.exit(Effect.scoped(holdDataDirectory(directory)));
      assert.isTrue(Exit.isSuccess(next));
    }).pipe(Effect.provide(BunServices.layer)),
  );
});

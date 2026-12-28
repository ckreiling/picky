import { BunServices } from "@effect/platform-bun";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { assert, describe, it } from "@effect/vitest";
import { VoteId } from "@picky/contracts";
import { correctNotes, CrateStore, fixturePicks, fixtureSleeves, ListenerStore } from "@picky/core";
import { Effect, Exit, FileSystem } from "effect";
import { SqlClient } from "effect/sql";

import {
  DataDirectoryInUse,
  DataDirectoryUnusable,
  holdDataDirectory,
  layerCrateDatabase,
} from "../src/index.ts";
import { migrations } from "../src/migrations.ts";

const temporaryDirectory = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  return yield* files.makeTempDirectoryScoped({ prefix: "picky-storage-" });
});

/** Opens the database, runs the body and closes it again, like one service run. */
const session = <A, E>(filename: string, body: Effect.Effect<A, E, CrateStore | ListenerStore>) =>
  body.pipe(Effect.provide(layerCrateDatabase(filename)));

const inMemory = <A, E>(body: Effect.Effect<A, E, CrateStore | ListenerStore>) => session(":memory:", body);

const [first, second] = fixtureSleeves;
assert(first !== undefined && second !== undefined);

describe("CrateStore", () => {
  it.effect("moves to the next sleeve after a vote and back after an undo", () =>
    inMemory(
      Effect.gen(function* () {
        const store = yield* CrateStore;
        assert.lengthOf(yield* store.stock(fixturePicks), fixtureSleeves.length);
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
        yield* store.stock(fixturePicks);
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
        yield* store.stock(fixturePicks);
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
        yield* store.stock(fixturePicks);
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
          yield* store.stock(fixturePicks);
          yield* store.castVote(first.albumKey, "like");
        }),
      );
      yield* session(
        filename,
        Effect.gen(function* () {
          const store = yield* CrateStore;
          assert.deepStrictEqual(yield* store.stock(fixturePicks), []);
          assert.deepStrictEqual((yield* store.current).sleeve, second);
          assert.strictEqual((yield* store.history).recent[0]?.title, first.release.title);
        }),
      );
    }).pipe(Effect.provide(BunServices.layer)),
  );

  it.effect("opens the crate of the first release, with its vote", () =>
    Effect.gen(function* () {
      const filename = `${yield* temporaryDirectory}/picky.sqlite`;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* Effect.provideService(migrations["0001_create_crate_and_votes"], SqlClient.SqlClient, sql);
        yield* sql`
          CREATE TABLE effect_sql_migrations (
            migration_id INTEGER PRIMARY KEY NOT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            name VARCHAR(255) NOT NULL
          )
        `;
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (1, 'create_crate_and_votes')`;
        for (const { albumKey, release } of [first, second]) {
          // The first release knew nothing about videos and credits.
          const { credits: _credits, videos: _videos, ...old } = release;
          yield* sql`
            INSERT INTO sleeves (album_key, release, note, evidence, added_at)
            VALUES (${albumKey}, ${JSON.stringify(old)}, 'Old note', '[]', '2026-01-01T00:00:00Z')
          `;
        }
        yield* sql`
          INSERT INTO votes (album_key, verdict, cast_at) VALUES (${first.albumKey}, 'like', '2026-01-02T00:00:00Z')
        `;
      }).pipe(Effect.provide(SqliteClient.layer({ filename })));
      yield* session(
        filename,
        Effect.gen(function* () {
          const store = yield* CrateStore;
          const { sleeve } = yield* store.current;
          assert.deepInclude(sleeve, { albumKey: second.albumKey, note: "Old note", lane: "start" });
          assert.deepStrictEqual(sleeve?.release.videos, []);
          assert.strictEqual((yield* store.likes)[0]?.sleeve.albumKey, first.albumKey);
          // The like has a note from an older version, until it is written again.
          const [dated] = yield* store.dated;
          assert.strictEqual(dated?.albumKey, first.albumKey);
          const [corrected] = correctNotes(yield* store.dated, yield* (yield* ListenerStore).listener);
          assert(corrected !== undefined);
          yield* store.correct([corrected]);
          assert.strictEqual((yield* store.likes)[0]?.sleeve.note, first.note);
          assert.isEmpty(yield* store.dated);
        }),
      );
    }).pipe(Effect.provide(BunServices.layer)),
  );

  it.effect("writes the notes again that took a word in a title for a mood, and no others", () =>
    Effect.gen(function* () {
      const filename = `${yield* temporaryDirectory}/picky.sqlite`;
      yield* session(
        filename,
        Effect.gen(function* () {
          const store = yield* CrateStore;
          yield* store.stock(fixturePicks.slice(0, 2));
          yield* store.castVote(first.albumKey, "like");
          yield* store.castVote(second.albumKey, "like");
          assert.isEmpty(yield* store.dated);
        }),
      );
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        // As the version before left it.
        yield* sql`
          UPDATE sleeves SET note = 'The mood is a guess: late at night (“Night” in the title).'
          WHERE album_key = ${second.albumKey}
        `;
        yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id = 4`;
      }).pipe(Effect.provide(SqliteClient.layer({ filename })));
      yield* session(
        filename,
        Effect.gen(function* () {
          const dated = yield* (yield* CrateStore).dated;
          assert.deepStrictEqual(
            dated.map(({ albumKey }) => albumKey),
            [second.albumKey],
          );
        }),
      );
    }).pipe(Effect.provide(BunServices.layer)),
  );

  it.effect("sorts what waits, but never the record on screen, and undo still brings back the last one", () =>
    inMemory(
      Effect.gen(function* () {
        const store = yield* CrateStore;
        yield* store.stock(fixturePicks.slice(0, 4));
        const [, , third, fourth] = fixtureSleeves;
        assert(third !== undefined && fourth !== undefined);
        const vote = yield* store.castVote(first.albumKey, "pass");
        // The caller may be behind: the second record is on screen by now.
        yield* store.arrange([fourth.albumKey, second.albumKey, third.albumKey], [second.albumKey], []);
        assert.strictEqual((yield* store.current).sleeve?.albumKey, second.albumKey);
        yield* store.undoVote(vote.voteId);
        assert.strictEqual((yield* store.current).sleeve?.albumKey, first.albumKey);
        yield* store.castVote(first.albumKey, "pass");
        yield* store.castVote(second.albumKey, "pass");
        assert.strictEqual((yield* store.current).sleeve?.albumKey, fourth.albumKey);
      }),
    ),
  );

  it.effect("puts a record at the back without a vote, and undo still finds the last one", () =>
    inMemory(
      Effect.gen(function* () {
        const store = yield* CrateStore;
        const listeners = yield* ListenerStore;
        yield* store.stock(fixturePicks.slice(0, 3));
        const vote = yield* store.castVote(first.albumKey, "pass");
        yield* store.setAside(second.albumKey);
        assert.strictEqual((yield* Effect.flip(store.setAside(second.albumKey)))._tag, "SleeveNotCurrent");
        const { waiting } = yield* listeners.listener;
        assert.deepStrictEqual(
          waiting.map(({ albumKey, isAside }) => [albumKey, isAside]),
          [
            [fixtureSleeves[2]?.albumKey, false],
            [second.albumKey, true],
          ],
        );
        assert.strictEqual((yield* store.history).passed, 1);
        yield* store.undoVote(vote.voteId);
        assert.strictEqual((yield* store.current).sleeve?.albumKey, first.albumKey);
      }),
    ),
  );

  it.effect("brings up the record the listener chose, and moves nothing when that no longer waits", () =>
    inMemory(
      Effect.gen(function* () {
        const store = yield* CrateStore;
        yield* store.stock(fixturePicks.slice(0, 4));
        const [a, b, c, d] = fixtureSleeves.map(({ albumKey }) => albumKey);
        assert(a !== undefined && b !== undefined && c !== undefined && d !== undefined);
        const top = store.current.pipe(Effect.map(({ sleeve }) => sleeve?.albumKey));
        yield* store.setAside(a, c);
        assert.strictEqual(yield* top, c);
        // What was put back can be chosen as well, and then counts as waiting again.
        yield* store.setAside(c, a);
        assert.strictEqual(yield* top, a);
        yield* store.castVote(a, "pass");
        assert.strictEqual(yield* top, b);
        assert.strictEqual((yield* Effect.flip(store.setAside(b, a)))._tag, "SleeveGone");
        assert.strictEqual(yield* top, b);
        // Choosing the one that is on top already moves nothing either.
        yield* store.setAside(b, b);
        assert.strictEqual(yield* top, b);
        yield* store.setAside(b);
        assert.strictEqual(yield* top, d);
        assert.strictEqual((yield* store.current).remaining, 3);
      }),
    ),
  );

  it.effect("takes back the picks that relied on a like that was undone", () =>
    inMemory(
      Effect.gen(function* () {
        const store = yield* CrateStore;
        const [a, b, c, d] = fixturePicks;
        assert(a !== undefined && b !== undefined && c !== undefined && d !== undefined);
        const origin = { ...c.origin, lane: "close", seeds: [a.sleeve.albumKey], own: null } as const;
        yield* store.stock([a, b, { ...c, origin }, d]);
        const vote = yield* store.castVote(a.sleeve.albumKey, "like");
        // A pick that was judged and brought back is history, but it still leaves the crate.
        yield* store.arrange([c.sleeve.albumKey], [], []);
        yield* store.castVote(b.sleeve.albumKey, "pass");
        const judged = yield* store.castVote(c.sleeve.albumKey, "like");
        yield* store.undoVote(judged.voteId);
        yield* store.undoVote((yield* store.history).recent[0]?.voteId ?? vote.voteId);
        yield* store.undoVote(vote.voteId);
        assert.deepInclude(yield* store.current, { remaining: 3, total: 3 });

        // A later dig may find it again. Repeating the old undo must not touch what follows a new like.
        yield* store.castVote(a.sleeve.albumKey, "like");
        assert.deepStrictEqual(yield* store.stock([{ ...c, origin }]), [c.sleeve.albumKey]);
        yield* store.undoVote(vote.voteId);
        assert.deepInclude(yield* store.current, { remaining: 3, total: 4 });
      }),
    ),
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

const owned = (releaseId: number) => ({ releaseId, artist: "A", title: "B", label: null });

describe("ListenerStore", () => {
  const reading = {
    search: "dub",
    styles: ["Dub"],
    genres: [],
    moods: [],
    countries: [],
    years: null,
    avoid: [],
    deep: false,
  };

  it.effect("lets a direction for this crate run out, and gives a vote back when it is undone", () =>
    inMemory(
      Effect.gen(function* () {
        const store = yield* CrateStore;
        const listeners = yield* ListenerStore;
        yield* store.stock(fixturePicks);
        const direction = listeners.listener.pipe(Effect.map((listener) => listener.direction));
        yield* listeners.steer({ text: "dub", scope: "crate", reading });
        assert.strictEqual((yield* direction)?.votesLeft, 12);
        const vote = yield* store.castVote(first.albumKey, "pass");
        assert.strictEqual((yield* direction)?.votesLeft, 11);
        yield* store.undoVote(vote.voteId);
        assert.strictEqual((yield* direction)?.votesLeft, 12);
        // Taking back a clear, and then the vote before it, gives that vote back as well.
        const again = yield* store.castVote(first.albumKey, "pass");
        yield* listeners.steer(null);
        yield* listeners.steer({ text: "dub", scope: "crate", reading, votesLeft: 11 });
        assert.strictEqual((yield* direction)?.votesLeft, 11);
        yield* store.undoVote(again.voteId);
        assert.strictEqual((yield* direction)?.votesLeft, 12);
        // One that comes back after a detour has the votes it had left, and goes on from there.
        yield* listeners.steer({ text: "dub", scope: "crate", reading, votesLeft: 3 });
        yield* store.castVote(first.albumKey, "pass");
        assert.strictEqual((yield* direction)?.votesLeft, 2);
        yield* listeners.steer({ text: "dub", scope: "lasting", reading });
        assert.deepInclude(yield* direction, { votesLeft: null, scope: "lasting" });
        yield* listeners.steer(null);
        assert.isNull(yield* direction);
      }),
    ),
  );

  it.effect("remembers each earlier direction once, the latest first", () =>
    inMemory(
      Effect.gen(function* () {
        const listeners = yield* ListenerStore;
        for (const text of ["dub", "été", "Brazilian jazz", "Été", "Dub"]) {
          yield* listeners.steer({ text, scope: text === "Dub" ? "lasting" : "crate", reading });
        }
        yield* listeners.steer(null);
        assert.deepStrictEqual(yield* listeners.earlierDirections, [
          { text: "Dub", scope: "lasting" },
          { text: "Été", scope: "crate" },
          { text: "Brazilian jazz", scope: "crate" },
        ]);
      }),
    ),
  );

  it.effect("reads the words of a direction again, however an older version understood them", () =>
    inMemory(
      Effect.gen(function* () {
        const listeners = yield* ListenerStore;
        const stale = { ...reading, years: { from: 1970, to: 1979 } };
        for (const scope of ["crate", "lasting"] as const) {
          yield* listeners.steer({ text: "Late ’70s dub", scope, reading: stale });
          const { direction } = yield* listeners.listener;
          assert.deepStrictEqual(direction?.reading.years, { from: 1976, to: 1979 });
        }
      }),
    ),
  );

  it.effect("keeps one stance per thread", () =>
    inMemory(
      Effect.gen(function* () {
        const listeners = yield* ListenerStore;
        const thread = { id: "style:dub", kind: "style", name: "Dub" } as const;
        yield* listeners.setStance(thread, "more");
        yield* listeners.setStance(thread, "less");
        assert.deepStrictEqual((yield* listeners.listener).stances, [{ thread, stance: "less" }]);
        yield* listeners.setStance(thread, "auto");
        assert.deepStrictEqual((yield* listeners.listener).stances, []);

        // An older version knew artists by name only. Letting go of one lets go of that too.
        yield* listeners.setStance({ id: "artist:joanna", kind: "artist", name: "Joanna" }, "more");
        yield* listeners.setStance({ id: "artist#7", kind: "artist", name: "Joanna" }, "auto");
        assert.deepStrictEqual((yield* listeners.listener).stances, []);
      }),
    ),
  );

  it.effect("keeps an older choice by name when another of that name is followed too", () =>
    inMemory(
      Effect.gen(function* () {
        const store = yield* CrateStore;
        const listeners = yield* ListenerStore;
        const [pick] = fixturePicks;
        assert(pick !== undefined);
        const { sleeve } = pick;
        const release = { ...sleeve.release, artist: "Joanna", leaders: [{ artistId: 10, name: "Joanna" }] };
        yield* store.stock([{ ...pick, sleeve: { ...sleeve, release } }]);
        yield* listeners.setStance({ id: "artist:joanna", kind: "artist", name: "Joanna" }, "more");
        yield* store.castVote(sleeve.albumKey, "like");
        const other = { id: "artist#20", kind: "artist", name: "Joanna" } as const;
        const followed = listeners.listener.pipe(
          Effect.map(({ stances }) => stances.map(({ thread }) => thread.id).toSorted()),
        );
        yield* listeners.setStance(other, "more");
        assert.deepStrictEqual(yield* followed, ["artist#10", "artist#20"]);
        yield* listeners.setStance(other, "auto");
        assert.deepStrictEqual(yield* followed, ["artist#10"]);
      }),
    ),
  );

  it.effect("replaces the owned records as a whole", () =>
    inMemory(
      Effect.gen(function* () {
        const listeners = yield* ListenerStore;

        yield* listeners.replaceOwned([owned(1), owned(2)]);
        assert.strictEqual(yield* listeners.replaceOwned([owned(3)]), 2);
        assert.deepStrictEqual((yield* listeners.listener).owned, [owned(3)]);
      }),
    ),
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

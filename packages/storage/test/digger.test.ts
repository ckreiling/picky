import { assert, describe, it } from "@effect/vitest";
import {
  type AlbumKey,
  type Lane,
  albumKeyOf,
  type Release,
  ReleaseId,
  ReleaseNotFound,
  type ThreadRef,
  UpstreamUnavailable,
} from "@picky/contracts";
import { CrateStore, Digger, DiggerLayer, ListenerStore, ReleaseCatalog } from "@picky/core";
import { Effect, Fiber, Latch, Layer } from "effect";
import { TestClock } from "effect/testing";

import { layerCrateDatabase } from "../src/index.ts";

const album = (id: number, style: string, label: string): Release => ({
  source: { _tag: "Discogs", releaseId: ReleaseId.make(id), masterId: id * 1000 },
  artist: `Artist ${id}`,
  title: `Album ${id}`,
  year: 1975,
  country: "Japan",
  label,
  catalogNumber: null,
  pressing: "Vinyl, LP, Album",
  genres: [],
  styles: [style],
  coverUrl: "https://i.discogs.com/invented.jpg",
  videos: [{ youtubeId: "aaaaaaaaaaa", title: "Side A", seconds: 60 }],
  credits: [],
});

const fusion: ThreadRef = { id: "style:fusion", kind: "style", name: "Fusion" };

/** A catalog that a test can empty, break or hold back. */
const makeWorld = Effect.gen(function* () {
  const gate = yield* Latch.make(true);
  const state = { albums: Array.of<Release>(), isDown: false, searches: 0 };
  const down = new UpstreamUnavailable({ upstream: "Discogs", reason: "rate-limited" });
  const catalog = Layer.succeed(
    ReleaseCatalog,
    ReleaseCatalog.of({
      search: () => Effect.succeed([]),
      find: ({ limit }) =>
        Effect.gen(function* () {
          state.searches += 1;
          const { albums, isDown } = state;
          yield* gate.await;
          return isDown ? yield* down : albums.slice(0, limit);
        }),
      lookUp: (releaseId) =>
        Effect.suspend(() => {
          const found = state.albums.find(({ source }) => source.releaseId === releaseId);
          return found === undefined
            ? Effect.fail(new ReleaseNotFound({ releaseId }))
            : Effect.succeed(found);
        }),
    }),
  );
  return {
    gate,
    state,
    layer: DiggerLayer.pipe(Layer.provideMerge(layerCrateDatabase(":memory:")), Layer.provide(catalog)),
  };
});

const many = (count: number) =>
  Array.from({ length: count }, (_, index) => album(index + 1, "Dub", `Label ${index + 1}`));

const stock = (albums: ReadonlyArray<Release>, lane: Lane = "start") =>
  Effect.gen(function* () {
    const store = yield* CrateStore;
    yield* store.stock(
      albums.map((release) => ({
        sleeve: { albumKey: albumKeyOf(release.source), release, note: "", evidence: [], lane },
        origin: null,
      })),
    );
  });

const crateKeys = Effect.gen(function* () {
  const { listener } = yield* ListenerStore;
  return (yield* listener).waiting.map(({ albumKey }): AlbumKey => albumKey);
});

/** Lets the worker run until it waits for something again. */
const settle = TestClock.adjust("1 second");

describe("Digger", () => {
  it.effect("adds nothing that relies on a like undone during the dig", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const store = yield* CrateStore;
        yield* settle;
        yield* stock([album(1, "Fusion", "Kite")]);
        const { sleeve } = yield* store.current;
        assert(sleeve !== null);
        const { voteId } = yield* store.castVote(sleeve.albumKey, "like");
        state.albums = [album(2, "Fusion", "Kite"), album(3, "Fusion", "Kite")];
        yield* gate.close;
        yield* digger.start;
        yield* settle;
        yield* digger.retune(store.undoVote(voteId), "if-low");
        yield* gate.open;
        yield* TestClock.adjust("5 seconds");
        const { waiting } = yield* (yield* ListenerStore).listener;
        assert.isAbove(waiting.length, 1);
        assert.isFalse(waiting.some(({ note }) => note.includes("liked")));
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not put a paused record in an empty crate after a search that began before", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      state.albums = [album(1, "Fusion", "Kite"), album(2, "Dub", "Kite")];
      yield* gate.close;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* settle;
        yield* digger.retune(listeners.setStance(fusion, "pause"), "always");
        yield* gate.open;
        yield* TestClock.adjust("5 seconds");
        const { waiting } = yield* (yield* ListenerStore).listener;
        assert.deepStrictEqual(
          waiting.map(({ release }) => release.styles),
          [["Dub"]],
        );
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("tries again when it said it would, also after a dig that someone waited for", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const store = yield* CrateStore;
        state.albums = [album(9, "Dub", "Kite")];
        yield* digger.start;
        yield* settle;
        // The last dig went well, so the worker has no reason to look at the clock.
        assert.isNull((yield* digger.status).nextTryAt);
        state.isDown = true;
        const report = yield* digger.dig(true);
        assert.isNotNull(report?.problem);
        assert.isNotNull((yield* digger.status).nextTryAt);
        state.isDown = false;
        state.albums = [album(1, "Dub", "Kite")];
        yield* TestClock.adjust("1 minute");
        assert.strictEqual((yield* store.current).remaining, 2);
        assert.isNull((yield* digger.status).nextTryAt);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("looks again after finding nothing, so an empty crate does not stay empty", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const store = yield* CrateStore;
        yield* settle;
        state.albums = [album(1, "Dub", "Kite")];
        yield* TestClock.adjust("6 minutes");
        assert.strictEqual((yield* store.current).remaining, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("remembers changes of taste while the catalog is down, without asking it each time", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      state.isDown = true;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const store = yield* CrateStore;
        const listeners = yield* ListenerStore;
        // Enough to need no dig, so only the change of taste asks for one.
        yield* stock(Array.from({ length: 8 }, (_, index) => album(index + 1, "Dub", "Kite")));
        yield* settle;
        const before = state.searches;
        for (let count = 0; count < 5; count += 1) {
          yield* digger.retune(listeners.setStance(fusion, count % 2 === 0 ? "more" : "auto"), "always");
          yield* settle;
        }
        const perDig = 12;
        assert.isAtMost(state.searches - before, perDig);
        state.isDown = false;
        state.albums = [album(20, "Fusion", "Kite")];
        yield* TestClock.adjust("2 minutes");
        assert.strictEqual((yield* store.current).remaining, 9);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("digs after the first like, without waiting for the crate to run low", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const store = yield* CrateStore;
        yield* stock(Array.from({ length: 10 }, (_, index) => album(index + 1, "Dub", `Label ${index}`)));
        yield* settle;
        assert.strictEqual(state.searches, 0);
        const [first] = yield* crateKeys;
        assert(first !== undefined);
        state.albums = [album(20, "Dub", "Kite"), album(21, "Dub", "Kite")];
        yield* digger.follow(store.castVote(first, "like"));
        yield* settle;
        const { waiting } = yield* (yield* ListenerStore).listener;
        assert.isTrue(waiting.some(({ lane }) => lane === "close"));
        // Now something follows from the like, so another vote needs no dig.
        const { searches } = state;
        const [next] = yield* crateKeys;
        assert(next !== undefined);
        yield* digger.follow(store.castVote(next, "pass"));
        yield* settle;
        assert.strictEqual(state.searches, searches);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("sorts what waits after each vote, however full the crate is", () =>
    Effect.gen(function* () {
      const { layer } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const store = yield* CrateStore;
        yield* settle;
        const others = [2, 3, 4, 5, 6, 7].map((id) => album(id, "Dub", `Label ${id}`));
        yield* stock([album(1, "Fusion", "Kite"), ...others, album(8, "Fusion", "Kite")]);
        const [first, second, , , , , , last] = yield* crateKeys;
        assert(first !== undefined && second !== undefined);
        yield* digger.follow(store.castVote(first, "like"));
        assert.deepStrictEqual((yield* crateKeys).slice(0, 2), [second, last]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("keeps a dig that is due until it added something, whatever else happens", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(many(8));
        yield* settle;
        // First the catalog fails, and an ordinary dig comes in between.
        state.isDown = true;
        yield* digger.retune(listeners.setStance(fusion, "more"), "always");
        yield* settle;
        yield* digger.dig(false);
        assert.isNotNull((yield* digger.status).nextTryAt);
        // Then it works and has nothing new.
        state.isDown = false;
        yield* TestClock.adjust("2 minutes");
        assert.strictEqual((yield* digger.status).last?.problem, null);
        assert.isNotNull((yield* digger.status).nextTryAt);
        state.albums = [album(20, "Fusion", "Kite")];
        yield* TestClock.adjust("30 minutes");
        assert.strictEqual((yield* crateKeys).length, 9);
        assert.isNull((yield* digger.status).nextTryAt);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not ask a catalog again that just failed for a dig someone waited for", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(many(8));
        yield* settle;
        state.isDown = true;
        yield* gate.close;
        const waited = yield* Effect.forkChild(digger.dig(true));
        yield* settle;
        yield* digger.retune(listeners.setStance(fusion, "more"), "always");
        yield* settle;
        yield* gate.open;
        yield* Fiber.join(waited);
        yield* settle;
        assert.strictEqual((yield* listeners.listener).digs, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("answers a change of taste during a dig with one new dig", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      state.albums = many(20);
      yield* gate.close;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* settle;
        yield* digger.retune(listeners.setStance(fusion, "more"), "always");
        yield* gate.open;
        yield* TestClock.adjust("5 seconds");
        const { digs, waiting } = yield* listeners.listener;
        assert.strictEqual(digs, 1);
        // Two digs would have filled it past a full crate.
        assert.isAtMost(waiting.length, 12);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not let a vote bring up a record that is being ruled out", () =>
    Effect.gen(function* () {
      const { layer } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const store = yield* CrateStore;
        const listeners = yield* ListenerStore;
        const saved = yield* Latch.make(false);
        const finish = yield* Latch.make(false);
        yield* stock(many(8));
        yield* settle;
        const [first, second] = yield* crateKeys;
        assert(first !== undefined && second !== undefined);
        const owned = [{ releaseId: 2, artist: "Artist 2", title: "Album 2", label: null }];
        const slowImport = listeners.replaceOwned(owned).pipe(
          Effect.tap(() => saved.open),
          Effect.tap(() => finish.await),
        );
        const importing = yield* Effect.forkChild(digger.retune(slowImport, "always"));
        yield* saved.await;
        const voting = yield* Effect.forkChild(digger.follow(store.castVote(first, "pass")));
        yield* settle;
        yield* finish.open;
        yield* Fiber.join(importing);
        yield* Fiber.join(voting);
        assert.notInclude(yield* crateKeys, second);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("digs after the first like when the crate only has what was asked for", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const store = yield* CrateStore;
        const listeners = yield* ListenerStore;
        yield* stock(many(8), "asked");
        yield* settle;
        const [first] = yield* crateKeys;
        assert(first !== undefined);
        state.albums = [album(20, "Dub", "Kite"), album(21, "Dub", "Kite")];
        yield* digger.follow(store.castVote(first, "like"));
        yield* settle;
        assert.isAbove((yield* listeners.listener).grounded, 0);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("reports only what stayed in a full crate", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        yield* stock(many(24));
        yield* settle;
        state.albums = [album(30, "Dub", "Kite"), album(31, "Dub", "Kite")];
        const before = new Set(yield* crateKeys);
        const report = yield* digger.dig(true);
        const after = (yield* crateKeys).filter((key) => !before.has(key));
        assert.strictEqual(report?.added, after.length);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("lets the agent add vinyl, but nothing the listener paused", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* settle;
        yield* digger.retune(listeners.setStance(fusion, "pause"), "always");
        yield* settle;
        state.albums = [
          album(1, "Fusion", "Kite"),
          { ...album(2, "Dub", "Kite"), pressing: "CD, Album" },
          album(3, "Dub", "Kite"),
        ];
        const added = yield* Effect.forEach([1, 2, 3], (id) => digger.place(ReleaseId.make(id), "A note."));
        assert.deepStrictEqual(
          added.map((placed) => placed.added),
          [false, false, true],
        );
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("counts what the listener judged during the dig, and not what someone else added", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      state.albums = [album(1, "Dub", "Kite")];
      yield* gate.close;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        yield* settle;
        assert.isTrue((yield* digger.place(ReleaseId.make(1), "A note.")).added);
        yield* gate.open;
        yield* settle;
        assert.strictEqual((yield* digger.status).last?.added, 0);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("finishes an import whose caller left, before the next vote", () =>
    Effect.gen(function* () {
      const { layer } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const store = yield* CrateStore;
        const listeners = yield* ListenerStore;
        const saved = yield* Latch.make(false);
        yield* stock(many(8));
        yield* settle;
        const [first, second] = yield* crateKeys;
        assert(first !== undefined && second !== undefined);
        const owned = [{ releaseId: 2, artist: "Artist 2", title: "Album 2", label: null }];
        const slowImport = listeners
          .replaceOwned(owned)
          .pipe(Effect.tap(() => saved.open.pipe(Effect.andThen(Effect.sleep("1 second")))));
        const importing = yield* Effect.forkChild(digger.retune(slowImport, "always"));
        yield* saved.await;
        const leaving = yield* Effect.forkChild(Fiber.interrupt(importing));
        const voting = yield* Effect.forkChild(digger.follow(store.castVote(first, "pass")));
        yield* TestClock.adjust("2 seconds");
        yield* Fiber.join(leaving);
        yield* Fiber.join(voting);
        assert.notInclude(yield* crateKeys, second);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("gives a first like one dig, also in a full crate and after a dig that found nothing", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const store = yield* CrateStore;
        const listeners = yield* ListenerStore;
        yield* stock(many(24), "asked");
        yield* settle;
        yield* digger.dig(true);
        assert.isNotNull((yield* digger.status).nextTryAt);
        const vote = Effect.fnUntraced(function* (verdict: "like" | "pass") {
          const [front] = yield* crateKeys;
          assert(front !== undefined);
          yield* digger.follow(store.castVote(front, verdict));
          yield* settle;
          return (yield* listeners.listener).digs;
        });
        assert.strictEqual(yield* vote("like"), 2);
        // Nothing was found for it. More votes do not ask again before the pause is over.
        assert.strictEqual(yield* vote("pass"), 2);
        state.albums = [album(40, "Dub", "Kite")];
        yield* TestClock.adjust("11 minutes");
        assert.isAbove((yield* listeners.listener).grounded, 0);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not repeat a dig that replaced an outdated one", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      state.albums = many(2);
      yield* gate.close;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* settle;
        yield* digger.retune(listeners.setStance(fusion, "more"), "always");
        yield* gate.open;
        yield* TestClock.adjust("5 seconds");
        assert.strictEqual((yield* listeners.listener).digs, 1);
        assert.isNull((yield* digger.status).nextTryAt);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("still digs in the background when a caller who waited for a dig leaves", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        yield* stock(many(8));
        yield* settle;
        state.albums = [album(20, "Dub", "Kite")];
        yield* gate.close;
        const waited = yield* Effect.forkChild(digger.dig(true));
        yield* settle;
        yield* digger.start;
        yield* Fiber.interrupt(waited);
        yield* gate.open;
        yield* settle;
        assert.strictEqual((yield* crateKeys).length, 9);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("starts with a short wait when a catalog fails after digs that found nothing", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        yield* TestClock.adjust("2 hours");
        state.isDown = true;
        yield* digger.dig(true);
        yield* settle;
        state.isDown = false;
        state.albums = many(1);
        yield* TestClock.adjust("45 seconds");
        assert.strictEqual((yield* crateKeys).length, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("follows a change of taste when the caller leaves before the outdated dig starts over", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(many(8));
        yield* settle;
        state.albums = [album(20, "Fusion", "Kite")];
        yield* gate.close;
        const waited = yield* Effect.forkChild(digger.dig(true));
        yield* settle;
        yield* digger.retune(listeners.setStance(fusion, "more"), "always");
        yield* gate.open;
        yield* TestClock.adjust("300 millis");
        yield* Fiber.interrupt(waited);
        yield* TestClock.adjust("2 seconds");
        assert.strictEqual((yield* crateKeys).length, 9);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not repeat a dig someone waited for, which already followed the change of taste", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        state.albums = many(1);
        yield* digger.start;
        yield* settle;
        state.albums = [album(2, "Fusion", "Kite")];
        yield* gate.close;
        const waited = yield* Effect.forkChild(digger.dig(true));
        yield* settle;
        yield* digger.retune(listeners.setStance(fusion, "more"), "always");
        yield* settle;
        const { digs } = yield* listeners.listener;
        yield* gate.open;
        yield* TestClock.adjust("5 seconds");
        yield* Fiber.join(waited);
        assert.strictEqual((yield* listeners.listener).digs, digs + 1);
        assert.isNull((yield* digger.status).nextTryAt);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not make an interrupted dig wait for an older pause", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        yield* settle;
        assert.isNotNull((yield* digger.status).nextTryAt);
        yield* gate.close;
        const waited = yield* Effect.forkChild(digger.dig(true));
        yield* settle;
        yield* Fiber.interrupt(waited);
        state.albums = many(1);
        yield* gate.open;
        yield* settle;
        assert.strictEqual((yield* crateKeys).length, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not take an old like for a new one, and starts a new like with a short wait", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const store = yield* CrateStore;
        const listeners = yield* ListenerStore;
        yield* stock(many(9), "asked");
        yield* settle;
        const vote = Effect.fnUntraced(function* (verdict: "like" | "pass") {
          const [front] = yield* crateKeys;
          assert(front !== undefined);
          yield* digger.follow(store.castVote(front, verdict));
          yield* settle;
        });
        // An empty dig, then a like that finds nothing either. Its wait does not grow from the first.
        yield* digger.dig(true);
        yield* vote("like");
        assert.strictEqual((yield* listeners.listener).digs, 2);
        state.albums = [album(40, "Dub", "Label 1")];
        yield* TestClock.adjust("5 minutes");
        assert.strictEqual((yield* listeners.listener).grounded, 1);
        // Another empty dig while that pick waits, then votes until the pick is gone.
        yield* digger.dig(true);
        const { digs } = yield* listeners.listener;
        yield* vote("pass");
        yield* vote("pass");
        assert.strictEqual((yield* listeners.listener).grounded, 0);
        assert.strictEqual((yield* listeners.listener).digs, digs);
      }).pipe(Effect.provide(layer));
    }),
  );
});

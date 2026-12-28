import { assert, describe, it } from "@effect/vitest";
import {
  type AlbumKey,
  albumKeyOf,
  type Release,
  ReleaseId,
  ReleaseNotFound,
  type ThreadRef,
  UpstreamUnavailable,
} from "@picky/contracts";
import { CrateStore, Digger, DiggerLayer, ListenerStore, ReleaseCatalog } from "@picky/core";
import { Effect, Latch, Layer } from "effect";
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

const stock = (albums: ReadonlyArray<Release>) =>
  Effect.gen(function* () {
    const store = yield* CrateStore;
    yield* store.stock(
      albums.map((release) => ({
        sleeve: { albumKey: albumKeyOf(release.source), release, note: "", evidence: [], lane: "start" },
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
        yield* store.castVote(first, "like");
        yield* digger.follow;
        yield* settle;
        const { waiting } = yield* (yield* ListenerStore).listener;
        assert.isTrue(waiting.some(({ lane }) => lane === "close"));
        // Now something follows from the like, so another vote needs no dig.
        const { searches } = state;
        yield* digger.follow;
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
        yield* store.castVote(first, "like");
        yield* digger.follow;
        assert.deepStrictEqual((yield* crateKeys).slice(0, 2), [second, last]);
      }).pipe(Effect.provide(layer));
    }),
  );
});

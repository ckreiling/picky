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
import {
  Capabilities,
  type CatalogQuery,
  CrateStore,
  Digger,
  DiggerLayer,
  type Errand,
  InBackground,
  ListenerStore,
  readDirection,
  ReleaseCatalog,
  ServiceInfo,
} from "@picky/core";
import { DateTime, Effect, Fiber, Latch, Layer, Option } from "effect";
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
  leaders: [],
});

const NO_ORIGIN = {
  query: "",
  seeds: [],
  score: 0,
  direction: null,
  thread: null,
  own: null,
  byMeaning: false,
  meantFor: null,
};

const style = (name: string): ThreadRef => ({ id: `style:${name.toLowerCase()}`, kind: "style", name });
const fusion = style("Fusion");

const toward = (text: string) => ({ text, scope: "lasting", reading: readDirection(text) }) as const;

const lateDub = {
  text: "warm dub, late at night",
  scope: "lasting",
  reading: readDirection("warm dub, late at night"),
} as const;

const testInfo = {
  version: "test",
  mode: "fixture",
  startedAt: DateTime.makeUnsafe("2026-01-01T00:00:00Z"),
} as const;

/** A catalog that a test can empty, break or hold back. */
const makeWorldWith = Effect.fnUntraced(function* (hasMeaning: boolean) {
  const gate = yield* Latch.make(true);
  const state = {
    albums: Array.of<Release>(),
    isDown: false,
    searches: 0,
    lookups: 0,
    /** Runs before a search waits at the gate. */
    onSearch: (_query: CatalogQuery): Effect.Effect<unknown> => Effect.void,
    /** Runs before a lookup answers. */
    onLookUp: (_releaseId: ReleaseId): Effect.Effect<unknown> => Effect.void,
    /** Why a search fails, if it does. */
    failing: (_query: CatalogQuery): UpstreamUnavailable | undefined => undefined,
    /** Why the search by meaning does not work, so that the one by facts stands in for it. */
    meaningTrouble: Option.getOrNull(Option.none<UpstreamUnavailable>()),
    /** Why searches by facts fail, so that one by meaning stands in for them. */
    outage: Option.getOrUndefined(Option.none<UpstreamUnavailable>()),
    /** What the search by meaning finds, seconds after the one by facts. */
    meant: Array.of<Release>(),
  };
  const down = new UpstreamUnavailable({ upstream: "Discogs", reason: "rate-limited" });
  const catalog = Layer.succeed(
    ReleaseCatalog,
    ReleaseCatalog.of({
      hasMeaning,
      search: () => Effect.succeed({ releases: [], byMeaning: false, trouble: null }),
      find: (query) =>
        Effect.gen(function* () {
          const { limit } = query;
          state.searches += 1;
          yield* state.onSearch(query);
          const { albums, isDown } = state;
          yield* gate.await;
          if (isDown) return yield* down;
          const failure = state.failing(query);
          if (failure !== undefined) return yield* failure;
          const trouble = state.meaningTrouble;
          if (hasMeaning && query.depth === "deep" && trouble !== null) {
            return { releases: albums.slice(0, limit), byMeaning: false, trouble };
          }
          if (hasMeaning && query.depth === "deep") {
            yield* Effect.sleep("3 seconds");
            return { releases: state.meant, byMeaning: true, trouble: null };
          }
          const { outage } = state;
          if (outage !== undefined) return { releases: state.meant, byMeaning: true, trouble: null, outage };
          return { releases: albums.slice(0, limit), byMeaning: false, trouble: null };
        }),
      lookUp: (releaseId) =>
        Effect.gen(function* () {
          state.lookups += 1;
          yield* state.onLookUp(releaseId);
          const found = [...state.albums, ...state.meant].find(
            ({ source }) => source.releaseId === releaseId,
          );
          return found ?? (yield* new ReleaseNotFound({ releaseId }));
        }),
    }),
  );
  return {
    gate,
    state,
    layer: DiggerLayer.pipe(Layer.provideMerge(layerCrateDatabase(":memory:")), Layer.provideMerge(catalog)),
  };
});

const makeWorld = makeWorldWith(false);

const many = (count: number) =>
  Array.from({ length: count }, (_, index) => album(index + 1, "Dub", `Label ${index + 1}`));

const stock = (albums: ReadonlyArray<Release>, lane: Lane = "start") =>
  Effect.gen(function* () {
    const store = yield* CrateStore;
    yield* store.stock(
      albums.map((release) => ({
        sleeve: { albumKey: albumKeyOf(release.source), release, note: "", evidence: [], lane },
        origin: { ...NO_ORIGIN, lane },
      })),
    );
  });

const crateKeys = Effect.gen(function* () {
  const { listener } = yield* ListenerStore;
  return (yield* listener).waiting.map(({ albumKey }): AlbumKey => albumKey);
});

/** Lets time pass in small steps. A dig hands over between its parts, and each step gives it a turn. */
const pass = (seconds: number) =>
  Effect.repeat(TestClock.adjust("20 millis"), { times: seconds * 50 - 1 }).pipe(Effect.asVoid);

/** Lets the worker run until it waits for something again. */
const settle = pass(1);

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
        yield* pass(5);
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
        yield* pass(5);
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
        yield* settle;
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
        yield* settle;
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
        yield* settle;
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

  it.effect("adds one record without a video in a dig, also when it looks in two rounds", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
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
        yield* listeners.steer({ text: "dub", scope: "lasting", reading });
        state.albums = many(6).map((release) => Object.assign(release, { videos: [] }));
        yield* digger.dig(true);
        assert.strictEqual((yield* crateKeys).length, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("turns away what its full record shows to be from another place or time than was asked", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* settle;
        const text = "Jamaican marimbas from the 70s";
        yield* listeners.steer({ text, scope: "lasting", reading: readDirection(text) });
        const [elsewhere, later, unknown] = many(3);
        assert(elsewhere !== undefined && later !== undefined && unknown !== undefined);
        state.albums = [
          { ...elsewhere, country: "Brazil" },
          { ...later, country: "Jamaica", year: 1999 },
          // Nothing was searched for "marimbas" here, so nobody knows whether this is one.
          { ...unknown, country: null, year: null },
        ];
        yield* digger.dig(true);
        const { waiting } = yield* listeners.listener;
        assert.deepStrictEqual(
          waiting
            .filter(({ origin }) => origin?.direction === text)
            .map(({ release }) => release.source.releaseId),
          [],
        );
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
        yield* settle;
        assert.strictEqual((yield* digger.status).last?.problem, null);
        assert.isNotNull((yield* digger.status).nextTryAt);
        state.albums = [album(20, "Fusion", "Kite")];
        yield* TestClock.adjust("30 minutes");
        yield* settle;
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
        yield* pass(5);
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
        yield* pass(2);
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
        yield* stock(many(24));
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
        yield* settle;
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
        yield* pass(5);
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
        yield* settle;
        state.isDown = true;
        yield* digger.dig(true);
        yield* settle;
        state.isDown = false;
        state.albums = many(1);
        yield* TestClock.adjust("45 seconds");
        yield* settle;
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
        yield* pass(2);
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
        yield* pass(5);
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
        yield* stock(many(9));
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
        yield* settle;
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

  const dub = { text: "dub", scope: "crate", reading: readDirection("dub") } as const;

  it.effect("moves what already fits a direction to the front, says why, and takes that back again", () =>
    Effect.gen(function* () {
      const { layer } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* settle;
        yield* stock([
          album(1, "Folk", "Kite"),
          ...[2, 3, 4, 5, 6, 7].map((id) => album(id, "Soul", `Label ${id}`)),
          album(8, "Dub", "Kite"),
        ]);
        yield* digger.retune(listeners.steer(dub), "always");
        const [held, next] = (yield* listeners.listener).waiting;
        assert.strictEqual(held?.release.title, "Album 1");
        assert.strictEqual(next?.release.title, "Album 8");
        assert.strictEqual(next?.lane, "asked");
        assert.include(next?.note ?? "", "You asked for “dub”");
        yield* digger.retune(listeners.steer(null), "always");
        const after = (yield* listeners.listener).waiting.find(({ release }) => release.title === "Album 8");
        assert.strictEqual(after?.lane, "start");
        assert.notInclude(after?.note ?? "", "asked");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("answers a direction and a followed thread apart, and counts both as asked for", () =>
    Effect.gen(function* () {
      const { layer } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        const crates = yield* CrateStore;
        yield* settle;
        yield* stock([
          album(1, "Dub", "Label 1"),
          album(2, "Fusion", "Label 2"),
          album(3, "Soul", "Label 3"),
          album(4, "Dub", "Label 4"),
          album(5, "Folk", "Label 5"),
        ]);
        yield* digger.retune(listeners.setStance(fusion, "more"), "always");
        yield* digger.retune(listeners.steer(dub), "always");
        const crate = yield* Capabilities.openCrate.run({});
        // The record on top answers the direction, and is not on the thread.
        assert.isTrue(crate.steering.currentFits);
        assert.strictEqual(crate.steering.waiting, 1);
        assert.deepStrictEqual(crate.steering.following, [{ thread: fusion, here: false, waiting: 1 }]);
        assert.deepStrictEqual(crate.ahead, ["asked", "followed", "open", "open"]);
        assert.strictEqual(crate.next?.title, "Album 4");
        yield* digger.follow(crates.setAside(albumKeyOf(album(1, "Dub", "Label 1").source)));
        assert.deepStrictEqual((yield* Capabilities.openCrate.run({})).ahead, [
          "followed",
          "open",
          "open",
          "later",
        ]);
      }).pipe(
        Effect.provide(layer),
        Effect.provideService(ServiceInfo, {
          version: "test",
          mode: "fixture",
          startedAt: DateTime.makeUnsafe("2026-01-01T00:00:00Z"),
        }),
      );
    }),
  );

  it.effect("puts what was asked for right behind the held record before the rest of the dig is done", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 8 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        state.albums = [album(20, "Dub", "Kite")];
        // The searches for the direction pass, and those after them have to wait.
        state.onSearch = (query) => (query.styles?.includes("Dub") === true ? gate.open : gate.close);
        yield* digger.retune(listeners.steer(dub), "always");
        yield* settle;
        assert.isTrue((yield* digger.status).digging);
        const [, next] = (yield* listeners.listener).waiting;
        assert.strictEqual(next?.release.title, "Album 20");
        assert.strictEqual(next?.lane, "asked");
        yield* gate.open;
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("shows the first answers while another search for the direction still runs", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 8 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        state.albums = [album(20, "Dub", "Kite")];
        // The search by meaning hangs. The one by facts answers.
        state.onSearch = ({ depth }) => (depth === "deep" ? Effect.never : gate.open);
        yield* digger.retune(listeners.steer(dub), "always");
        yield* settle;
        const { digging, progress } = yield* digger.status;
        assert.isTrue(digging);
        assert.deepInclude(progress, { added: 1, checked: 1, isAnswering: true });
        assert.strictEqual((yield* listeners.listener).waiting[1]?.release.title, "Album 20");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("keeps places for what the slower search by meaning finds for a mood", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(true);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 8 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        state.albums = Array.from({ length: 12 }, (_, index) => album(index + 20, "Dub", `Mark ${index}`));
        state.meant = Array.from({ length: 5 }, (_, index) => album(index + 40, "Dub", `Sign ${index}`));
        const text = "warm dub, late at night";
        yield* digger.retune(
          listeners.steer({ text, scope: "lasting", reading: readDirection(text) }),
          "always",
        );
        yield* settle;
        const found = listeners.listener.pipe(
          Effect.map(({ waiting }) => waiting.filter(({ origin }) => origin?.direction === text)),
        );
        assert.strictEqual((yield* found).length, 5);
        yield* pass(3);
        const all = yield* found;
        assert.strictEqual(all.length, 8);
        assert.strictEqual(all.filter(({ origin }) => origin?.byMeaning === true).length, 3);
        // What may have the mood comes up before what only has the tag.
        assert.isTrue(all.slice(0, 3).every(({ origin }) => origin?.byMeaning === true));
        assert.strictEqual((yield* listeners.lastDig)?.meaning?.added, 3);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("keeps lookups for the slower search by meaning when the finds by facts are no good", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(true);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        // Without a cover or a video none of these can go in the crate.
        state.albums = Array.from({ length: 40 }, (_, index) =>
          Object.assign(album(index + 20, "Dub", `Mark ${index}`), { coverUrl: null, videos: [] }),
        );
        state.meant = Array.from({ length: 5 }, (_, index) => album(index + 70, "Dub", `Sign ${index}`));
        yield* digger.retune(listeners.steer(lateDub), "always");
        yield* pass(5);
        const { waiting } = yield* listeners.listener;
        assert.isAtLeast(waiting.filter(({ origin }) => origin?.byMeaning === true).length, 3);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("says that a search by meaning came close to a record that another one found first", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(true);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        const both = Array.from({ length: 4 }, (_, index) => album(index + 20, "Dub", `Mark ${index}`));
        state.albums = both;
        state.meant = both.slice(2);
        yield* digger.retune(listeners.steer(lateDub), "always");
        yield* pass(5);
        const crate = yield* Capabilities.openCrate.run({});
        const meant = crate.steering.answers.filter(({ match }) => match.byMeaning);
        assert.deepStrictEqual(meant.map(({ title }) => title).toSorted(), ["Album 22", "Album 23"]);
        assert.strictEqual(crate.dig.last?.meaning?.added, 2);
        // They are what to look at first, wherever the other search had put them.
        assert.deepStrictEqual(
          crate.steering.answers.slice(0, 2).map(({ match }) => match.byMeaning),
          [true, true],
        );
      }).pipe(Effect.provide(layer), Effect.provideService(ServiceInfo, testInfo));
    }),
  );

  it.effect("ends with enough, without waiting for a lookup that was one too many", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        const { lookups } = state;
        state.albums = Array.from({ length: 30 }, (_, index) => album(index + 20, "Dub", `Mark ${index}`));
        // One answer never comes. The others are enough.
        state.onLookUp = () => (state.lookups === lookups + 2 ? Effect.never : Effect.void);
        yield* digger.retune(listeners.steer(dub), "always");
        yield* settle;
        assert.isFalse((yield* digger.status).digging);
        const crate = yield* Capabilities.openCrate.run({});
        assert.strictEqual(crate.steering.answers.length, 8);
      }).pipe(Effect.provide(layer), Effect.provideService(ServiceInfo, testInfo));
    }),
  );

  it.effect("asks again for a direction whose search failed, instead of taking it for dry", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 5 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        const down = new UpstreamUnavailable({ upstream: "Discogs", reason: "timeout" });
        let isBroken = true;
        // Only the searches for the direction fail. The rest of the dig finds enough for a full crate.
        state.albums = Array.from({ length: 20 }, (_, index) => album(index + 20, "Soul", `Mark ${index}`));
        state.failing = ({ styles }) => (isBroken && styles?.includes("Dub") === true ? down : undefined);
        yield* digger.retune(listeners.steer(dub), "always");
        yield* settle;
        assert.isNotNull((yield* digger.status).nextTryAt);
        isBroken = false;
        state.albums = Array.from({ length: 10 }, (_, index) => album(index + 60, "Dub", `Sign ${index}`));
        yield* TestClock.adjust("1 minute");
        yield* settle;
        const { waiting } = yield* listeners.listener;
        assert.isAtLeast(waiting.filter(({ release }) => release.styles.includes("Dub")).length, 3);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("fills up the crate past what it is about to let go of", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        const store = yield* CrateStore;
        yield* settle;
        yield* stock([album(1, "Folk", "Label 1")]);
        yield* store.stock(
          Array.from({ length: 11 }, (_, index) => album(index + 2, "Disco", `Label ${index + 2}`)).map(
            (release) => ({
              sleeve: {
                albumKey: albumKeyOf(release.source),
                release,
                note: "",
                evidence: [],
                lane: "asked",
              },
              origin: { ...NO_ORIGIN, lane: "asked", direction: "disco", query: "style: Disco" },
            }),
          ),
        );
        const dubs = Array.from({ length: 4 }, (_, index) => album(index + 20, "Dub", `Mark ${index}`));
        const others = Array.from({ length: 20 }, (_, index) => album(index + 30, "Soul", `Sign ${index}`));
        // Any of them can be looked up, and each search gets what it asks for.
        state.meant = [...dubs, ...others];
        state.onSearch = ({ styles }) =>
          Effect.sync(() => {
            state.albums = styles?.includes("Dub") === true ? dubs : others;
          });
        yield* digger.retune(listeners.steer(dub), "always");
        yield* pass(3);
        const { waiting } = yield* listeners.listener;
        assert.isFalse(waiting.slice(1).some(({ release }) => release.styles.includes("Disco")));
        assert.strictEqual(waiting.length, 12);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("drops the search for a direction that a vote just ended", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        const store = yield* CrateStore;
        yield* settle;
        yield* stock(Array.from({ length: 14 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* digger.retune(listeners.steer({ ...dub, scope: "crate" }), "if-low");
        yield* settle;
        yield* gate.close;
        state.albums = Array.from({ length: 10 }, (_, index) => album(index + 40, "Dub", `Mark ${index}`));
        yield* digger.start;
        yield* settle;
        assert.isTrue((yield* digger.status).digging);
        while ((yield* listeners.listener).direction !== null) {
          const [front] = yield* crateKeys;
          assert(front !== undefined);
          yield* digger.follow(store.castVote(front, "pass"));
        }
        yield* gate.open;
        yield* pass(3);
        const { waiting } = yield* listeners.listener;
        assert.isFalse(waiting.some(({ origin }) => origin?.direction === "dub"));
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("looks up only a few for a like while the crate is full of what was asked for", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        const store = yield* CrateStore;
        yield* settle;
        yield* stock(Array.from({ length: 14 }, (_, index) => album(index + 1, "Dub", `Label ${index}`)));
        yield* digger.retune(listeners.steer(dub), "if-low");
        yield* pass(2);
        state.albums = Array.from({ length: 30 }, (_, index) => album(index + 50, "Dub", `Mark ${index}`));
        const { lookups } = state;
        const [first] = yield* crateKeys;
        assert(first !== undefined);
        yield* digger.follow(store.castVote(first, "like"));
        yield* settle;
        assert.isFalse((yield* digger.status).digging);
        assert.isAbove(state.lookups, lookups);
        assert.isAtMost(state.lookups - lookups, 6);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("asks no more for a direction that nothing was found for, once enough waits", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* settle;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* digger.retune(listeners.steer(dub), "always");
        yield* pass(2);
        const { searches } = state;
        for (let minute = 0; minute < 90; minute += 1) {
          yield* TestClock.adjust("1 minute");
          yield* pass(1);
        }
        assert.strictEqual(state.searches, searches);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("tries again when the search by meaning failed and another one stood in without a find", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(true);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 8 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        state.meaningTrouble = new UpstreamUnavailable({ upstream: "Pinecone", reason: "timeout" });
        yield* digger.retune(listeners.steer(lateDub), "always");
        yield* pass(5);
        assert.isNotNull((yield* digger.status).nextTryAt);
        state.meaningTrouble = null;
        state.meant = Array.from({ length: 4 }, (_, index) => album(index + 70, "Dub", `Sign ${index}`));
        yield* TestClock.adjust("1 minute");
        yield* pass(5);
        const { waiting } = yield* listeners.listener;
        assert.strictEqual(waiting.filter(({ origin }) => origin?.byMeaning === true).length, 4);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("says that a record without a video was found by meaning too", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(true);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        const silent = Object.assign(album(20, "Dub", "Mark"), { videos: [] });
        state.albums = [silent];
        state.meant = [silent];
        yield* digger.retune(listeners.steer(lateDub), "always");
        yield* pass(5);
        const { waiting } = yield* listeners.listener;
        const found = waiting.find(({ release }) => release.title === "Album 20");
        assert.strictEqual(found?.origin?.meantFor, lateDub.text);
        assert.strictEqual((yield* listeners.lastDig)?.meaning?.added, 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not fill up a direction for a like, while it has a few answers", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        const store = yield* CrateStore;
        yield* settle;
        yield* stock([
          ...Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)),
          ...Array.from({ length: 3 }, (_, index) => album(index + 20, "Dub", `Mark ${index}`)),
        ]);
        yield* digger.retune(listeners.steer(dub), "if-low");
        yield* pass(2);
        state.albums = Array.from({ length: 30 }, (_, index) => album(index + 50, "Dub", `Sign ${index}`));
        const { lookups } = state;
        const [first] = yield* crateKeys;
        assert(first !== undefined);
        yield* digger.follow(store.castVote(first, "like"));
        yield* settle;
        assert.isFalse((yield* digger.status).digging);
        assert.isAtMost(state.lookups - lookups, 6);
        assert.isAtMost((yield* crateKeys).length, 17);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("looks for a thread as soon as it is followed, also next to a direction", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 8 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        yield* digger.retune(listeners.steer(dub), "always");
        yield* settle;
        const isQuiet = Array.of<boolean>();
        state.onSearch = (query) =>
          InBackground.pipe(
            Effect.map((wanted) => {
              if (query.text === "Fusion") isQuiet.push(wanted !== null && !wanted.awaited.isOpen());
            }),
          );
        yield* digger.retune(listeners.setStance(fusion, "more"), "always");
        yield* settle;
        assert.deepStrictEqual(isQuiet, [false]);
        // Later digs look for it in their own time.
        isQuiet.length = 0;
        yield* digger.retune(listeners.steer({ ...dub, text: "dub again" }), "always");
        yield* settle;
        assert.deepStrictEqual(isQuiet, [true]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not hold back what fits for a slow search for the name", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        const text = "warm dub piano";
        state.albums = Array.from({ length: 12 }, (_, index) => album(index + 20, "Dub", `Mark ${index}`));
        state.onSearch = ({ styles }) => (styles === undefined ? Effect.never : Effect.void);
        yield* digger.retune(
          listeners.steer({ text, scope: "lasting", reading: readDirection(text) }),
          "always",
        );
        yield* pass(3);
        const { waiting } = yield* listeners.listener;
        // Half of the places wait for the name.
        assert.strictEqual(waiting.filter(({ origin }) => origin?.direction === text).length, 4);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("takes a record that was turned away when a slower search speaks for it", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(true);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        // A ballad may be warm or not. One tag is not enough to say so.
        const ballad = album(20, "Ballad", "Mark");
        state.albums = [ballad];
        state.meant = [ballad];
        const { lookups } = state;
        yield* digger.retune(listeners.steer(toward("warm")), "always");
        yield* pass(5);
        const { waiting } = yield* listeners.listener;
        const found = waiting.find(({ release }) => release.title === "Album 20");
        assert.strictEqual(found?.origin?.meantFor, "warm");
        assert.strictEqual(state.lookups, lookups + 1);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("knows what a search by meaning came close to without a mood as well", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(true);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        const [, near] = (yield* listeners.listener).waiting;
        assert.isDefined(near);
        state.meant = [near.release];
        yield* digger.retune(listeners.steer(toward("piano")), "always");
        yield* pass(5);
        const [, next] = (yield* listeners.listener).waiting;
        assert.strictEqual(next?.albumKey, near.albumKey);
        assert.strictEqual(next?.origin?.meantFor, "piano");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("asks no more for a direction that has answers and gets nothing new", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(false);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        yield* stock(Array.from({ length: 3 }, (_, index) => album(index + 20, "Dub", `Mark ${index}`)));
        yield* digger.retune(listeners.steer(dub), "always");
        yield* pass(2);
        const { searches } = state;
        assert.isNull((yield* digger.status).nextTryAt);
        yield* TestClock.adjust("2 hours");
        yield* settle;
        assert.strictEqual(state.searches, searches);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("tries again for what failed, also when the same dig added something", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(true);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        state.meaningTrouble = new UpstreamUnavailable({ upstream: "Pinecone", reason: "timeout" });
        state.albums = [album(20, "Dub", "Mark")];
        yield* digger.retune(listeners.steer(lateDub), "always");
        yield* pass(5);
        assert.strictEqual((yield* listeners.lastDig)?.added, 1);
        assert.isNotNull((yield* digger.status).nextTryAt);
        // Now the direction has enough, and the search for a thread that was just followed fails.
        state.meaningTrouble = null;
        state.albums = Array.from({ length: 12 }, (_, index) => album(index + 30, "Dub", `Sign ${index}`));
        const down = new UpstreamUnavailable({ upstream: "Discogs", reason: "timeout" });
        let isBroken = true;
        state.failing = ({ text }) => (isBroken && text === "Fusion" ? down : undefined);
        yield* TestClock.adjust("1 minute");
        yield* pass(5);
        yield* digger.retune(listeners.setStance(fusion, "more"), "always");
        yield* pass(5);
        assert.isNotNull((yield* digger.status).nextTryAt);
        isBroken = false;
        state.albums = [album(60, "Fusion", "Kite")];
        yield* TestClock.adjust("2 minutes");
        yield* pass(5);
        const { waiting } = yield* listeners.listener;
        assert.isTrue(waiting.some(({ release }) => release.title === "Album 60"));
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("looks for a new thread before a direction that gave nothing", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(false);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        yield* digger.retune(listeners.steer(dub), "always");
        yield* settle;
        const order = Array.of<string>();
        state.onSearch = ({ text }) => Effect.sync(() => order.push(text));
        yield* digger.retune(listeners.setStance(fusion, "more"), "always");
        yield* settle;
        assert.strictEqual(order[0], "Fusion");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("leaves places for what fits while the searches for a name and a mood are slow", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(true);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        yield* stock([album(15, "Dub", "Kite")]);
        const text = "warm dub piano";
        state.albums = Array.from({ length: 12 }, (_, index) => album(index + 20, "Dub", `Mark ${index}`));
        state.onSearch = (query) =>
          query.styles === undefined || query.depth === "deep" ? Effect.never : Effect.void;
        yield* digger.retune(listeners.steer(toward(text)), "always");
        yield* pass(3);
        const { waiting } = yield* listeners.listener;
        assert.strictEqual(waiting.filter(({ origin }) => origin?.direction === text).length, 2);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("finds something on a thread that was just followed, however much there is on an older one", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(false);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 3 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        yield* digger.retune(listeners.setStance(style("Dub"), "more"), "always");
        yield* pass(2);
        const dubs = Array.from({ length: 20 }, (_, index) => album(index + 20, "Dub", `Mark ${index}`));
        const others = Array.from({ length: 3 }, (_, index) => album(index + 60, "Fusion", `Sign ${index}`));
        state.meant = [...dubs, ...others];
        state.onSearch = ({ text }) =>
          Effect.sync(() => {
            state.albums = text === "Fusion" ? others : dubs;
          }).pipe(Effect.andThen(text === "Fusion" ? Effect.sleep("2 seconds") : Effect.void));
        yield* digger.retune(listeners.setStance(fusion, "more"), "always");
        yield* pass(5);
        const { waiting } = yield* listeners.listener;
        assert.isAtLeast(waiting.filter(({ release }) => release.styles.includes("Fusion")).length, 2);
        assert.isTrue(waiting.some(({ release }) => release.styles.includes("Dub")));
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("leaves a direction with enough answers alone while the search by meaning is down", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(true);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        yield* stock(Array.from({ length: 3 }, (_, index) => album(index + 20, "Dub", `Mark ${index}`)));
        state.meaningTrouble = new UpstreamUnavailable({ upstream: "Pinecone", reason: "timeout" });
        yield* digger.retune(listeners.steer(lateDub), "always");
        yield* pass(2);
        const { searches } = state;
        yield* TestClock.adjust("2 hours");
        yield* settle;
        assert.strictEqual(state.searches, searches);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not look again and again for more than the crate can hold", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(false);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 1 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        yield* stock(Array.from({ length: 24 }, (_, index) => album(index + 20, "Dub", `Mark ${index}`)));
        yield* digger.retune(listeners.steer(dub), "if-low");
        yield* pass(1);
        state.albums = Array.from({ length: 40 }, (_, index) => album(index + 100, "Dub", `Sign ${index}`));
        yield* digger.retune(listeners.setStance(fusion, "less"), "always");
        yield* pass(2);
        const { lookups } = state;
        yield* TestClock.adjust("2 hours");
        yield* settle;
        assert.strictEqual(state.lookups, lookups);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("knows a release that the search by meaning has without its master", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(true);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        const ballad = album(20, "Ballad", "Mark");
        state.albums = [ballad];
        state.meant = [
          { ...ballad, source: { _tag: "Discogs", releaseId: ReleaseId.make(20), masterId: null } },
        ];
        yield* digger.retune(listeners.steer(toward("warm")), "always");
        yield* pass(5);
        const { waiting } = yield* listeners.listener;
        assert.isTrue(waiting.some(({ origin }) => origin?.meantFor === "warm"));
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("lets go of the finds for a direction once votes have ended it", () =>
    Effect.gen(function* () {
      const { layer } = yield* makeWorldWith(false);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 16 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        const store = yield* CrateStore;
        yield* store.stock(
          Array.from({ length: 3 }, (_, index) => album(index + 40, "Dub", `Mark ${index}`)).map(
            (release) => ({
              sleeve: {
                albumKey: albumKeyOf(release.source),
                release,
                note: "",
                evidence: [],
                lane: "asked",
              },
              origin: { ...NO_ORIGIN, lane: "asked", direction: "dub", query: "Dub" },
            }),
          ),
        );
        yield* digger.retune(listeners.steer({ ...dub, scope: "crate", votesLeft: 1 }), "if-low");
        yield* pass(2);
        const [front] = yield* crateKeys;
        assert.isDefined(front);
        yield* digger.follow(store.castVote(front, "pass"));
        assert.isNull((yield* listeners.listener).direction);
        const [, ...behind] = (yield* listeners.listener).waiting;
        assert.isFalse(behind.some(({ note }) => note.includes("Found earlier")));
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("leaves two places for what fits in a small dig as well", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(true);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        yield* stock(Array.from({ length: 5 }, (_, index) => album(index + 14, "Dub", `Kite ${index}`)));
        const text = "warm dub piano";
        state.albums = Array.from({ length: 12 }, (_, index) => album(index + 20, "Dub", `Mark ${index}`));
        state.onSearch = (query) =>
          query.styles === undefined || query.depth === "deep" ? Effect.never : Effect.void;
        yield* digger.retune(listeners.steer(toward(text)), "always");
        yield* pass(3);
        const { waiting } = yield* listeners.listener;
        assert.strictEqual(waiting.filter(({ origin }) => origin?.direction === text).length, 2);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("asks again when a search by meaning stood in for one by facts without a find", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(true);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        const outage = new UpstreamUnavailable({ upstream: "Discogs", reason: "rate-limited" });
        state.outage = outage;
        yield* digger.retune(listeners.steer(toward("warm fusion")), "always");
        yield* pass(5);
        assert.strictEqual((yield* listeners.lastDig)?.problem, outage.message);
        assert.isNotNull((yield* digger.status).nextTryAt);
        state.outage = undefined;
        state.albums = [album(40, "Fusion", "Kite")];
        yield* TestClock.adjust("1 minute");
        yield* pass(5);
        const { waiting } = yield* listeners.listener;
        assert.isTrue(waiting.some(({ release }) => release.title === "Album 40"));
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not dig again and again for a full crate after a follow or a cleared direction", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(false);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 25 }, (_, index) => album(index + 1, "Dub", `Label ${index}`)));
        yield* settle;
        state.albums = Array.from({ length: 40 }, (_, index) => album(index + 100, "Dub", `Sign ${index}`));
        const isLeftAlone = Effect.gen(function* () {
          yield* pass(2);
          const { lookups, searches } = state;
          yield* TestClock.adjust("2 hours");
          yield* settle;
          return state.lookups === lookups && state.searches === searches;
        });
        yield* digger.retune(listeners.setStance(style("Dub"), "more"), "always");
        assert.isTrue(yield* isLeftAlone);
        yield* digger.retune(listeners.steer(null), "always");
        assert.isTrue(yield* isLeftAlone);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not forget a followed thread that failed when another is followed", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(false);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 7 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        const down = new UpstreamUnavailable({ upstream: "Discogs", reason: "timeout" });
        let isBroken = true;
        const dubs = Array.from({ length: 20 }, (_, index) => album(index + 20, "Dub", `Mark ${index}`));
        const others = [album(60, "Fusion", "Kite"), album(61, "Fusion", "Heron")];
        state.meant = [...dubs, ...others];
        state.failing = ({ text }) => (isBroken && text === "Fusion" ? down : undefined);
        state.onSearch = ({ text }) =>
          Effect.sync(() => {
            state.albums = text === "Fusion" ? others : dubs;
          });
        yield* digger.retune(listeners.setStance(fusion, "more"), "always");
        yield* pass(2);
        yield* digger.retune(listeners.setStance(style("Dub"), "more"), "always");
        yield* TestClock.adjust("1 minute");
        yield* pass(2);
        assert.isNotNull((yield* digger.status).nextTryAt);
        isBroken = false;
        yield* TestClock.adjust("5 minutes");
        yield* pass(2);
        const { waiting } = yield* listeners.listener;
        assert.strictEqual(waiting.filter(({ release }) => release.styles.includes("Fusion")).length, 2);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("looks for every thread in one dig when many are followed at once", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(false);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        const names = ["Dub", "Fusion", "Bossanova", "Highlife", "Cumbia"];
        const finds = new Map(
          names.map((name, at) => [
            name,
            [0, 1, 2].map((index) => album(100 + at * 10 + index, name, `${name} ${index}`)),
          ]),
        );
        state.onSearch = ({ text }) =>
          Effect.sync(() => {
            state.albums = finds.get(text) ?? [];
          });
        yield* digger.retune(
          Effect.forEach(names, (name) => listeners.setStance(style(name), "more"), { discard: true }),
          "always",
        );
        yield* pass(2);
        const { waiting } = yield* listeners.listener;
        for (const name of names)
          assert.isAtLeast(waiting.filter(({ release }) => release.styles.includes(name)).length, 1, name);
        // Nothing failed, so there is nothing to try again.
        assert.isNull((yield* digger.status).nextTryAt);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("fills up a crate that is mostly finds for a direction that votes ended", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(false);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 6 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        const store = yield* CrateStore;
        yield* store.stock(
          Array.from({ length: 4 }, (_, index) => album(index + 40, "Dub", `Mark ${index}`)).map(
            (release) => ({
              sleeve: {
                albumKey: albumKeyOf(release.source),
                release,
                note: "",
                evidence: [],
                lane: "asked",
              },
              origin: { ...NO_ORIGIN, lane: "asked", direction: "dub", query: "Dub" },
            }),
          ),
        );
        yield* digger.retune(listeners.steer({ ...dub, scope: "crate", votesLeft: 1 }), "if-low");
        yield* pass(2);
        state.albums = Array.from({ length: 20 }, (_, index) => album(index + 60, "Folk", `Sign ${index}`));
        const [front] = yield* crateKeys;
        assert.isDefined(front);
        yield* digger.follow(store.castVote(front, "pass"));
        yield* pass(2);
        const [, ...behind] = (yield* listeners.listener).waiting;
        assert.isTrue(behind.some(({ release }) => release.styles.includes("Folk")));
        assert.isFalse(behind.some(({ note }) => note.includes("Found earlier")));
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("leaves places for what fits when the search by meaning is the faster one", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorldWith(true);
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        const text = "warm dub, jazz";
        state.albums = Array.from({ length: 15 }, (_, index) =>
          Object.assign(album(index + 20, "Bop", `Mark ${index}`), { genres: ["Jazz"] }),
        );
        state.meant = Array.from({ length: 10 }, (_, index) => album(index + 40, "Dub", `Sign ${index}`));
        // The one by meaning takes three seconds.
        state.onSearch = ({ depth }) => (depth === "wanted" ? Effect.sleep("5 seconds") : Effect.void);
        yield* digger.retune(listeners.steer(toward(text)), "always");
        yield* pass(4);
        const answers = Effect.map(listeners.listener, ({ waiting }) =>
          waiting.filter(({ origin }) => origin?.direction === text),
        );
        assert.strictEqual((yield* answers).length, 6);
        yield* pass(3);
        assert.strictEqual(
          (yield* answers).filter(({ release }) => release.genres.includes("Jazz")).length,
          2,
        );
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not offer to skip to a record that was set aside", () =>
    Effect.gen(function* () {
      const { layer } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        const store = yield* CrateStore;
        yield* settle;
        const own = album(1, "Fusion", "Kite");
        yield* stock([own, album(2, "Soul", "Heron")]);
        yield* digger.follow(store.setAside(albumKeyOf(own.source)));
        yield* digger.retune(listeners.setStance(fusion, "more"), "if-low");
        const { ahead, steering } = yield* Capabilities.openCrate.run({});
        assert.deepStrictEqual(ahead, ["later"]);
        assert.deepInclude(steering, { waiting: 0, nextFits: false });
      }).pipe(Effect.provide(layer), Effect.provideService(ServiceInfo, testInfo));
    }),
  );

  it.effect("looks up a few records for a like in a full crate, and not a whole dig", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const store = yield* CrateStore;
        yield* settle;
        yield* stock(Array.from({ length: 13 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        state.albums = Array.from({ length: 30 }, (_, index) => album(index + 50, "Soul", `Mark ${index}`));
        const [first] = yield* crateKeys;
        assert(first !== undefined);
        const lookups = state.lookups;
        yield* digger.follow(store.castVote(first, "like"));
        yield* settle;
        assert.isFalse((yield* digger.status).digging);
        assert.isAbove(state.lookups, lookups);
        assert.isAtMost(state.lookups - lookups, 6);
        assert.strictEqual((yield* crateKeys).length, 15);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not dig again after each vote for a direction the catalog has nothing for", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        const store = yield* CrateStore;
        yield* settle;
        yield* stock(Array.from({ length: 12 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* digger.retune(listeners.steer(dub), "always");
        yield* pass(2);
        const { searches } = state;
        assert.isAbove(searches, 0);
        for (let vote = 0; vote < 3; vote += 1) {
          const [front] = yield* crateKeys;
          assert(front !== undefined);
          yield* digger.follow(store.castVote(front, "pass"));
          yield* settle;
        }
        assert.strictEqual(state.searches, searches);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("leaves room for the listener's next request in the part of a dig nobody waits for", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* stock(Array.from({ length: 8 }, (_, index) => album(index + 1, "Soul", `Label ${index}`)));
        yield* settle;
        const seen = { asked: Array.of<boolean>(), rest: Array.of<boolean>() };
        state.onSearch = (query) =>
          InBackground.pipe(
            Effect.map((wanted) =>
              (query.styles?.includes("Dub") === true ? seen.asked : seen.rest).push(
                wanted !== null && !wanted.awaited.isOpen(),
              ),
            ),
          );
        yield* digger.retune(listeners.steer(dub), "always");
        yield* settle;
        assert.isNotEmpty(seen.asked);
        assert.isNotEmpty(seen.rest);
        assert.notInclude(seen.asked, true);
        assert.notInclude(seen.rest, false);
        // Someone who presses "Dig now" waits for all of it.
        seen.rest = [];
        yield* digger.dig(true);
        assert.isNotEmpty(seen.rest);
        assert.notInclude(seen.rest, true);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not hurry for a like that was taken back", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const crate = yield* CrateStore;
        const digger = yield* Digger;
        yield* settle;
        const start = Array.from({ length: 8 }, (_, index) => album(index + 1, "Soul", `Label ${index}`));
        const [first] = start;
        assert.isDefined(first);
        yield* stock(start);
        const isHurried = Array.of<boolean>();
        state.onSearch = () =>
          InBackground.pipe(
            Effect.map((wanted) => isHurried.push(wanted === null || wanted.awaited.isOpen())),
          );
        yield* gate.close;
        const vote = yield* digger.follow(crate.castVote(albumKeyOf(first.source), "like"));
        yield* settle;
        assert.isNotEmpty(isHurried);
        assert.notInclude(isHurried, false);
        isHurried.length = 0;
        yield* digger.retune(crate.undoVote(vote.voteId), "always", "unread");
        yield* settle;
        assert.isNotEmpty(isHurried);
        assert.notInclude(isHurried, true);
        yield* gate.open;
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("gets on with a dig it began by itself, once the listener waits for one", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const crate = yield* CrateStore;
        const digger = yield* Digger;
        yield* settle;
        const start = Array.from({ length: 4 }, (_, index) => album(index + 1, "Soul", `Label ${index}`));
        const waits = Array.of<Errand | null>();
        const isUnwanted = () => waits.every((wanted) => wanted?.awaited.isOpen() === false);
        state.onSearch = () => InBackground.pipe(Effect.map((wanted) => waits.push(wanted)));
        yield* gate.close;
        yield* stock(start);
        // Few are left, so Picky looks for more on its own.
        const [first] = start;
        assert.isDefined(first);
        yield* digger.follow(crate.castVote(albumKeyOf(first.source), "pass"));
        yield* TestClock.adjust("10 minutes");
        yield* settle;
        assert.isTrue((yield* digger.status).digging);
        assert.isNotEmpty(waits);
        assert.isTrue(isUnwanted());
        const asked = yield* Effect.forkChild(digger.dig(true));
        yield* settle;
        assert.isFalse(isUnwanted());
        yield* gate.open;
        yield* Fiber.join(asked);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("drops a dig under way as soon as the taste changes, instead of waiting for its answers", () =>
    Effect.gen(function* () {
      const { gate, layer, state } = yield* makeWorld;
      yield* gate.close;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const listeners = yield* ListenerStore;
        yield* settle;
        const { searches } = state;
        state.albums = [album(1, "Dub", "Kite")];
        state.onSearch = () => gate.open;
        yield* digger.retune(listeners.steer(dub), "always");
        yield* settle;
        assert.isAbove(state.searches, searches);
        assert.include((yield* listeners.listener).waiting[0]?.note ?? "", "You asked for “dub”");
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("shows a record that was set aside last, and digs as if it were not there", () =>
    Effect.gen(function* () {
      const { layer, state } = yield* makeWorld;
      yield* Effect.gen(function* () {
        const digger = yield* Digger;
        const store = yield* CrateStore;
        yield* stock(many(6));
        yield* settle;
        const { searches } = state;
        const [first] = yield* crateKeys;
        assert(first !== undefined);
        state.albums = many(9);
        yield* digger.follow(store.setAside(first));
        yield* settle;
        assert.isAbove(state.searches, searches);
        assert.strictEqual((yield* crateKeys).at(-1), first);
        assert.strictEqual((yield* crateKeys).length, 9);
      }).pipe(Effect.provide(layer));
    }),
  );
});

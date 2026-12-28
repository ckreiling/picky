import type { Mode, Sleeve } from "@picky/contracts";
import { CrateStore, Digger, FixtureCatalog, ListenerStore, ServiceInfo } from "@picky/core";
import { DateTime, Effect, Layer } from "effect";

/** What the agent can reach. Only reading is allowed: a vote or a change of taste would end the test. */
export const layerWorld = (mode: Mode, sleeve: Sleeve | null) =>
  Layer.mergeAll(
    Layer.succeed(CrateStore, {
      schemaVersion: 1,
      current: Effect.succeed({
        sleeve,
        remaining: sleeve === null ? 0 : 6,
        total: sleeve === null ? 0 : 6,
      }),
      history: Effect.die("not expected"),
      likes: Effect.die("not expected"),
      stock: () => Effect.die("not expected"),
      arrange: () => Effect.die("not expected"),
      dated: Effect.die("not expected"),
      correct: () => Effect.die("not expected"),
      castVote: () => Effect.die("not expected"),
      setAside: () => Effect.die("not expected"),
      undoVote: () => Effect.die("not expected"),
    }),
    Layer.succeed(ListenerStore, {
      listener: Effect.succeed({
        votes: [],
        waiting: [],
        grounded: 0,
        stances: [],
        direction: null,
        owned: [],
        digs: 0,
      }),
      setStance: () => Effect.die("not expected"),
      earlierDirections: Effect.succeed([]),
      steer: () => Effect.die("not expected"),
      replaceOwned: () => Effect.die("not expected"),
      logDig: () => Effect.die("not expected"),
      lastDig: Effect.succeed(null),
    }),
    Layer.succeed(Digger, {
      status: Effect.succeed({ digging: false, last: null, progress: null, nextTryAt: null }),
      topUp: Effect.die("not expected"),
      follow: () => Effect.die("not expected"),
      retune: () => Effect.die("not expected"),
      start: Effect.die("not expected"),
      dig: () => Effect.die("not expected"),
      place: () => Effect.die("not expected"),
    }),
    FixtureCatalog,
    Layer.succeed(ServiceInfo, {
      version: "test",
      mode,
      startedAt: DateTime.makeUnsafe("2026-01-01T00:00:00Z"),
    }),
  );

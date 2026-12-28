import * as Contracts from "@picky/contracts";
import { Effect } from "effect";

import { readCollection } from "./collection.ts";
import { readDirection } from "./direction.ts";
import { implement } from "./implement.ts";
import { CrateStore, Digger, ListenerStore, PickyAgent, ReleaseCatalog, ServiceInfo } from "./ports.ts";
import { judgementOf, threadsFor } from "./taste.ts";
import { threadsOf } from "./threads.ts";

const DEFAULT_SEARCH_LIMIT = 5;

export const openCrate = implement(
  Contracts.openCrate,
  Effect.fnUntraced(function* () {
    const { mode } = yield* ServiceInfo;
    const store = yield* CrateStore;
    const listeners = yield* ListenerStore;
    const digger = yield* Digger;
    const listener = yield* listeners.listener;
    const crate = yield* store.current;
    const { stanceOf } = judgementOf(listener);
    return {
      mode,
      ...crate,
      threads:
        crate.sleeve === null
          ? []
          : threadsOf(crate.sleeve.release).map((thread) => ({ thread, stance: stanceOf(thread) })),
      direction: listener.direction,
      dig: yield* digger.status,
    };
  }),
);

export const searchCatalog = implement(
  Contracts.searchCatalog,
  Effect.fnUntraced(function* ({ limit, query }) {
    const { mode } = yield* ServiceInfo;
    const catalog = yield* ReleaseCatalog;
    return { mode, releases: yield* catalog.search(query, limit ?? DEFAULT_SEARCH_LIMIT) };
  }),
);

export const lookUpRelease = implement(
  Contracts.lookUpRelease,
  Effect.fnUntraced(function* ({ releaseId }) {
    const catalog = yield* ReleaseCatalog;
    return yield* catalog.lookUp(releaseId);
  }),
);

export const castVote = implement(
  Contracts.castVote,
  Effect.fnUntraced(function* ({ albumKey, verdict }) {
    const store = yield* CrateStore;
    const vote = yield* store.castVote(albumKey, verdict);
    // The next record stays the same. Only what comes after it is sorted and dug again.
    const digger = yield* Digger;
    yield* digger.follow;
    return vote;
  }),
);

export const undoVote = implement(
  Contracts.undoVote,
  Effect.fnUntraced(function* ({ voteId }) {
    const store = yield* CrateStore;
    const digger = yield* Digger;
    return yield* digger.retune(store.undoVote(voteId), "if-low");
  }),
);

export const voteHistory = implement(
  Contracts.voteHistory,
  Effect.fnUntraced(function* () {
    const { history } = yield* CrateStore;
    return yield* history;
  }),
);

export const listLikes = implement(
  Contracts.listLikes,
  Effect.fnUntraced(function* () {
    const { mode } = yield* ServiceInfo;
    const { likes } = yield* CrateStore;
    return { mode, likes: yield* likes };
  }),
);

export const readTaste = implement(
  Contracts.readTaste,
  Effect.fnUntraced(function* () {
    const { mode } = yield* ServiceInfo;
    const listeners = yield* ListenerStore;
    const listener = yield* listeners.listener;
    const count = (wanted: Contracts.Verdict) =>
      listener.votes.filter(({ verdict }) => verdict === wanted).length;
    return {
      mode,
      threads: threadsFor(listener),
      direction: listener.direction,
      owned: listener.owned.length,
      liked: count("like"),
      passed: count("pass"),
    };
  }),
);

export const setThread = implement(
  Contracts.setThread,
  Effect.fnUntraced(function* ({ stance, thread }) {
    const listeners = yield* ListenerStore;
    const digger = yield* Digger;
    yield* digger.retune(listeners.setStance(thread, stance), "always");
    return { thread, stance };
  }),
);

export const steerDig = implement(
  Contracts.steerDig,
  Effect.fnUntraced(function* ({ scope, text }) {
    const listeners = yield* ListenerStore;
    const direction = text === null ? null : { text, scope, reading: readDirection(text) };
    const digger = yield* Digger;
    yield* digger.retune(listeners.steer(direction), "always");
    return { direction: (yield* listeners.listener).direction };
  }),
);

export const digNow = implement(
  Contracts.digNow,
  Effect.fnUntraced(function* ({ force, wait }) {
    const digger = yield* Digger;
    const report = wait ? yield* digger.dig(force) : yield* force ? digger.start : digger.topUp;
    const store = yield* CrateStore;
    return { remaining: (yield* store.current).remaining, report: report ?? null };
  }),
);

export const suggestRecord = implement(
  Contracts.suggestRecord,
  Effect.fnUntraced(function* ({ note, releaseId }) {
    const digger = yield* Digger;
    return yield* digger.place(releaseId, note);
  }),
);

export const importCollection = implement(
  Contracts.importCollection,
  Effect.fnUntraced(function* ({ csv }) {
    const read = readCollection(csv);
    if (read === undefined) return yield* new Contracts.CollectionUnreadable();
    const listeners = yield* ListenerStore;
    const digger = yield* Digger;
    yield* digger.retune(listeners.replaceOwned(read.owned), "always");
    return { owned: read.owned.length, skippedRows: read.skippedRows };
  }),
);

export const forgetCollection = implement(
  Contracts.forgetCollection,
  Effect.fnUntraced(function* () {
    const listeners = yield* ListenerStore;
    const digger = yield* Digger;
    return { forgotten: yield* digger.retune(listeners.replaceOwned([]), "if-low") };
  }),
);

export const askAgent = implement(
  Contracts.askAgent,
  Effect.fnUntraced(function* ({ message, requestId }) {
    const { mode } = yield* ServiceInfo;
    const agent = yield* PickyAgent;
    return { mode, model: agent.model, ...(yield* agent.ask(message, requestId)) };
  }),
);

export const serviceStatus = implement(
  Contracts.serviceStatus,
  Effect.fnUntraced(function* () {
    const info = yield* ServiceInfo;
    const agent = yield* PickyAgent;
    const store = yield* CrateStore;
    // Reading the crate is what makes this a health check of the database.
    yield* store.current;
    return {
      service: "picky" as const,
      ...info,
      schemaVersion: store.schemaVersion,
      agent: { model: agent.model, inference: agent.inference },
    };
  }),
);

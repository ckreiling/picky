import * as Contracts from "@picky/contracts";
import { Effect } from "effect";

import { implement } from "./implement.ts";
import { CrateStore, PickyAgent, ReleaseCatalog, ServiceInfo } from "./ports.ts";

const DEFAULT_SEARCH_LIMIT = 5;

export const openCrate = implement(
  Contracts.openCrate,
  Effect.fnUntraced(function* () {
    const { mode } = yield* ServiceInfo;
    const { current } = yield* CrateStore;
    return { mode, ...(yield* current) };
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
    return yield* store.castVote(albumKey, verdict);
  }),
);

export const undoVote = implement(
  Contracts.undoVote,
  Effect.fnUntraced(function* ({ voteId }) {
    const store = yield* CrateStore;
    return yield* store.undoVote(voteId);
  }),
);

export const voteHistory = implement(
  Contracts.voteHistory,
  Effect.fnUntraced(function* () {
    const { history } = yield* CrateStore;
    return yield* history;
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

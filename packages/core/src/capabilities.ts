import * as Contracts from "@picky/contracts";
import { Effect } from "effect";

import { readCollection } from "./collection.ts";
import { readDirection } from "./direction.ts";
import { implement } from "./implement.ts";
import { CrateStore, Digger, ListenerStore, PickyAgent, ReleaseCatalog, ServiceInfo } from "./ports.ts";
import { judgementOf, threadsFor, trailsOf, type Waiting } from "./taste.ts";
import { isOn } from "./threads.ts";

const DEFAULT_SEARCH_LIMIT = 5;
/** How many earlier directions to offer again. */
const MOST_EARLIER = 5;

export const openCrate = implement(
  Contracts.openCrate,
  Effect.fnUntraced(function* () {
    const { mode } = yield* ServiceInfo;
    const store = yield* CrateStore;
    const listeners = yield* ListenerStore;
    const digger = yield* Digger;
    const { hasMeaning } = yield* ReleaseCatalog;
    const { crate, listener } = yield* Effect.all({
      listener: listeners.listener,
      crate: store.current,
    }).pipe(
      // Two reads. A vote in between would make them say different things, so then both are done again.
      Effect.repeat({
        times: 3,
        while: ({ crate, listener }) =>
          crate.sleeve?.albumKey !== listener.waiting[0]?.albumKey ||
          crate.remaining !== listener.waiting.length,
      }),
    );
    const judgement = judgementOf(listener);
    const isCurrent = ({ albumKey }: { readonly albumKey: string }) => albumKey === crate.sleeve?.albumKey;
    const current = listener.waiting.find(isCurrent);
    const behind = listener.waiting.filter((sleeve) => !isCurrent(sleeve));
    const [next] = behind;
    const matchOf = ({ origin, release }: Waiting) => judgement.matchOf(release, origin) ?? null;
    const answersAmong = (sleeves: ReadonlyArray<Waiting>) =>
      sleeves.flatMap((sleeve) => {
        const match = matchOf(sleeve);
        const { albumKey, release } = sleeve;
        const { artist, country, coverUrl, title, year } = release;
        return match === null ? [] : [{ albumKey, artist, title, year, country, coverUrl, match }];
      });
    const answers = answersAmong(behind.filter(({ isAside }) => !isAside));
    const guessed = new Set(
      answers
        .filter(({ match }) => match.facts.length === 0 || Contracts.isMoodGuessed(match))
        .map(({ albumKey }) => albumKey),
    );
    const kindOf = (sleeve: Waiting) => {
      if (sleeve.isAside) return "later";
      if (guessed.has(sleeve.albumKey)) return "guess";
      if (matchOf(sleeve) !== null) return "asked";
      return judgement.fits(sleeve) ? "followed" : "open";
    };
    return {
      mode,
      ...crate,
      trails: crate.sleeve === null ? [] : trailsOf(crate.sleeve.release, listener, judgement),
      next:
        next === undefined
          ? null
          : {
              albumKey: next.albumKey,
              artist: next.release.artist,
              title: next.release.title,
              coverUrl: next.release.coverUrl,
            },
      steering: {
        following: listener.stances
          .filter(({ stance }) => stance === "more")
          .map(({ thread }) => ({
            thread,
            here: crate.sleeve !== null && isOn(crate.sleeve.release, thread),
            waiting: behind.filter(({ isAside, release }) => !isAside && isOn(release, thread)).length,
          })),
        currentFits: current !== undefined && judgement.answers(current),
        nextFits: next !== undefined && !next.isAside && judgement.answers(next),
        waiting: behind.filter((sleeve) => !sleeve.isAside && judgement.answers(sleeve)).length,
        match: current === undefined ? null : matchOf(current),
        answers,
        kept: answersAmong(behind.filter(({ isAside }) => isAside)),
        hasMeaning,
      },
      ahead: behind.map(kindOf),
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
    const { byMeaning, releases } = yield* catalog.search(query, limit ?? DEFAULT_SEARCH_LIMIT);
    return { mode, releases, byMeaning };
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
    const digger = yield* Digger;
    // The next record stays the same. Only what comes after it is sorted and dug again.
    return yield* digger.follow(store.castVote(albumKey, verdict));
  }),
);

export const undoVote = implement(
  Contracts.undoVote,
  Effect.fnUntraced(function* ({ voteId }) {
    const store = yield* CrateStore;
    const digger = yield* Digger;
    return yield* digger.retune(store.undoVote(voteId), "if-low", "unread");
  }),
);

export const setAside = implement(
  Contracts.setAside,
  Effect.fnUntraced(function* ({ albumKey, next }) {
    const store = yield* CrateStore;
    const digger = yield* Digger;
    return yield* digger.follow(store.setAside(albumKey, next));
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
      earlier: (yield* listeners.earlierDirections)
        .filter(({ text }) => text.toLowerCase() !== listener.direction?.text.toLowerCase())
        .slice(0, MOST_EARLIER),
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
    const stanceNow = Effect.map(listeners.listener, (listener) => judgementOf(listener).stanceOf(thread));
    // Pressing what is already chosen is no reason to dig.
    if ((yield* stanceNow) === stance) return { thread, stance, before: stance };
    // Read in the same step as the change, so nothing comes in between.
    const before = yield* digger.retune(
      Effect.tap(stanceNow, () => listeners.setStance(thread, stance)),
      "always",
    );
    return { thread, stance, before };
  }),
);

export const steerDig = implement(
  Contracts.steerDig,
  Effect.fnUntraced(function* ({ replaces, scope, text, votesLeft }) {
    const listeners = yield* ListenerStore;
    const direction =
      text === null
        ? null
        : { text, scope, reading: readDirection(text), ...(votesLeft !== undefined && { votesLeft }) };
    const digger = yield* Digger;
    const directionNow = Effect.map(listeners.listener, (listener) => listener.direction);
    /** What a page shows can be older than the last change. Clearing or undoing that must not touch this. */
    const check = (now: Contracts.Direction | null) =>
      replaces === undefined || now === null || now.text === replaces
        ? Effect.void
        : Effect.fail(new Contracts.DirectionReplaced({ text: now.text }));
    const current = yield* directionNow;
    yield* check(current);
    // The same words again, with nothing used of the votes they last for: a second press, not a wish.
    const isSame =
      current?.text === (text ?? undefined) &&
      (current === null ||
        (current.scope === scope &&
          current.votesLeft === (scope === "lasting" ? null : (votesLeft ?? Contracts.CRATE_VOTES))));
    if (isSame) return { direction: current, before: current };
    return yield* digger.retune(
      Effect.gen(function* () {
        const before = yield* directionNow;
        yield* check(before);
        yield* listeners.steer(direction);
        return { direction: yield* directionNow, before };
      }),
      "always",
    );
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

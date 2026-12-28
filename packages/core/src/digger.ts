import {
  albumKeyOf,
  type AlbumKey,
  type DigReport,
  type Release,
  type ReleaseId,
  type UpstreamUnavailable,
  type VoteId,
} from "@picky/contracts";
import {
  Array,
  Cause,
  Clock,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Latch,
  Layer,
  Queue,
  Ref,
  Result,
  Semaphore,
} from "effect";

import {
  arrangeCrate,
  type Candidate,
  chooseCandidates,
  correctNotes,
  isAsSearched,
  isBackAtTheLeader,
  isComplete,
  isVinylAlbum,
} from "./crate-order.ts";
import { writeNote } from "./notes.ts";
import { describeQuery, planDig, type SearchPath } from "./plan.ts";
import {
  CrateStore,
  Digger,
  type Finds,
  InBackground,
  ListenerStore,
  type Pick,
  ReleaseCatalog,
} from "./ports.ts";
import { judgementOf, knownAlbums, type Listener } from "./taste.ts";

/** Picky aims for this many records nobody has judged. */
const FULL = 12;
/** Below this many it looks for more by itself. */
const LOW = 6;
/** A dig that was asked for adds at least this many. */
const FRESH = 6;
/** Release lookups in one dig. Discogs allows 60 requests a minute. */
const MOST_LOOKUPS = 22;
const AT_ONCE = 4;
/** The part of a dig's goal and lookups that what the listener asked for may take. */
const ASKED_SHARE = 0.7;
/** Records without a video that one dig may add. They have a Discogs link instead. */
const MOST_SILENT = 1;
/** How long to wait after a dig that failed, and after one that found nothing new. Doubles each time. */
const FIRST_RETRY = Duration.seconds(45);
const FIRST_REST = Duration.minutes(5);
const LONGEST_WAIT = Duration.minutes(30);
/** A dig that lost to a change of taste waits this long, in case more changes follow. */
const SETTLE = Duration.millis(700);

const sentence = (failure: UpstreamUnavailable) => failure.message;

/** A break between digs. */
interface Pause {
  readonly until: DateTime.Utc;
  /** The last dig failed. Otherwise it worked and added nothing, which a change of taste can fix. */
  readonly failed: boolean;
}

/** What one attempt found out so far. It outlives an attempt that is cut short. */
interface Tally {
  /** How many records without a video it added. */
  silent: number;
  readonly placed: Array<AlbumKey>;
  readonly byMeaning: Set<AlbumKey>;
  looked: number;
  lookedByMeaning: number;
  lookups: number;
  /** A search or lookup that failed. */
  problem: UpstreamUnavailable | null;
  /** The catalog stopped answering, so there is no use in going on. */
  hasStopped: boolean;
  /** Why the search by meaning could not be used. */
  trouble: UpstreamUnavailable | null;
}

/** The records that wait for a verdict. Those set aside do not keep the crate full. */
const countFresh = ({ waiting }: Listener) => waiting.filter(({ isAside }) => !isAside).length;

/** The newest like, when nothing that waits follows from a like. */
const unansweredLike = ({ grounded, votes }: Listener) =>
  grounded > 0 ? undefined : votes.find(({ verdict }) => verdict === "like")?.voteId;

const make = Effect.gen(function* () {
  const crate = yield* CrateStore;
  const listeners = yield* ListenerStore;
  const catalog = yield* ReleaseCatalog;

  // What is left to do is state, not messages: a wake-up can be lost or doubled
  // without harm, because each dig decides what it owes once it has its turn.
  const wakeUps = yield* Queue.sliding<void>(1);
  /** Something happened that no dig has looked at yet. */
  const isNews = yield* Ref.make(false);
  const wake = Ref.set(isNews, true).pipe(Effect.andThen(Queue.offer(wakeUps, undefined)), Effect.asVoid);
  const turn = yield* Semaphore.make(1);
  const digging = yield* Ref.make(false);
  /** Open while someone waits for all of the running dig. It may start in the background and become urgent. */
  const wanted = yield* Latch.make(false);
  /** How many callers wait for a dig to end, or for their turn to dig. */
  const callers = yield* Ref.make(0);
  const hurry = Ref.get(digging).pipe(
    Effect.flatMap((isDigging) => (isDigging ? Effect.asVoid(wanted.open) : Effect.void)),
  );
  /** Held while a vote or a change of taste is made, and while a dig adds records. Taken after `turn`. */
  const change = yield* Semaphore.make(1);
  /** Goes up with each change of taste. A dig that was planned under an earlier one adds nothing. */
  const taste = yield* Ref.make(0);
  /** Completed by the next change of taste, so a dig under way does not finish work that is of no use. */
  const overtaken = yield* Ref.make(yield* Deferred.make<void>());
  /** A dig is due however full the crate is. It stays due until one has added something. */
  const owed = yield* Ref.make(false);
  /** The listener asked for a dig now, so a pause does not hold it back. */
  const asked = yield* Ref.make(false);
  /** The running dig was asked for like that. If it is cut short, the next one is too. */
  const isUrgent = yield* Ref.make(false);
  const pause = yield* Ref.make<Pause | null>(null);
  /** Digs in a row that ended the same way without adding anything. */
  const streak = yield* Ref.make({ failed: false, length: 0 });
  /** The newest like that a dig has looked at. Each one gets a dig, but only one. */
  const answered = yield* Ref.make<VoteId | undefined>(undefined);

  /** Sorts the crate and brings its notes up to date. The caller holds `change`. */
  const arrange = Effect.fnUntraced(function* (front: "read" | "unread" = "read") {
    const listener = yield* listeners.listener;
    const { notes, order, remove } = arrangeCrate(listener, judgementOf(listener), front);
    yield* crate.arrange(order, remove, notes);
  });

  /** The records that are in the crate, or were until the listener judged them. */
  const present = listeners.listener.pipe(
    Effect.map(({ votes, waiting }) => new Set([...waiting, ...votes].map(({ albumKey }) => albumKey))),
  );

  const isLikeUnanswered = Effect.fnUntraced(function* (listener: Listener) {
    const like = unansweredLike(listener);
    return like !== undefined && like !== (yield* Ref.get(answered));
  });

  /** Whether someone looks forward to all of a dig: they just liked something, or have nothing left to judge. */
  const isLookedForward = Effect.fnUntraced(function* (listener: Listener) {
    return countFresh(listener) === 0 || (yield* isLikeUnanswered(listener));
  });

  /**
   * Adds records and returns the new ones. None, when the taste they were chosen
   * for has changed. They are sorted in at once, so a good find is next in seconds.
   */
  const stock = (picks: ReadonlyArray<Pick>, planned: number) =>
    change.withPermit(
      Effect.gen(function* () {
        if (picks.length === 0 || (yield* Ref.get(taste)) !== planned) return [];
        const added = yield* crate.stock(picks);
        yield* arrange();
        return added;
      }).pipe(Effect.uninterruptible),
    );

  interface Found {
    readonly path: SearchPath;
    readonly finds: Finds;
  }

  const search = Effect.fnUntraced(function* (paths: ReadonlyArray<SearchPath>, tally: Tally) {
    const found = yield* Effect.forEach(
      paths,
      (path) =>
        catalog.find(path.query).pipe(
          Effect.map((finds): Found => ({ path, finds })),
          Effect.tapError((failure) => Effect.sync(() => void (tally.problem ??= failure))),
          Effect.option,
        ),
      { concurrency: AT_ONCE },
    );
    return Array.getSomes(found).map((entry) => {
      const { byMeaning, releases, trouble } = entry.finds;
      tally.looked += releases.length;
      if (byMeaning) tally.lookedByMeaning += releases.length;
      tally.trouble ??= trouble;
      return entry;
    });
  });

  /** Looks up finalists a few at a time and puts the good ones in the crate as they come. */
  const enrich = Effect.fnUntraced(function* (
    options: {
      readonly candidates: ReadonlyArray<Candidate>;
      /** The paths that were answered by the search by meaning. */
      readonly byMeaning: ReadonlySet<SearchPath>;
      readonly listener: Listener;
      readonly goal: number;
      readonly planned: number;
    },
    tally: Tally,
  ) {
    const { byMeaning, candidates, goal, listener, planned } = options;
    const judgement = judgementOf(listener);
    const known = knownAlbums(listener);
    const silent: Array<Pick> = [];
    const { placed } = tally;

    const answersPath = (release: Release) =>
      judgement.isAsked(release) || judgement.isFoundFor(release, listener.direction?.text ?? null);

    const toPick = (release: Release, { path }: Candidate): Pick => {
      const isByMeaning = byMeaning.has(path);
      const found = {
        lane: path.lane,
        query: isByMeaning ? path.query.text : describeQuery(path.query),
        direction: path.isDirection === true ? (listener.direction?.text ?? null) : null,
        thread: path.thread ?? null,
        own: null,
        byMeaning: isByMeaning,
        seeds: path.seed === undefined ? [] : [path.seed.albumKey],
      };
      const { evidence, lane, note, seeds } = writeNote(release, found, listener, judgement);
      return {
        sleeve: { albumKey: albumKeyOf(release.source), release, note, evidence, lane },
        origin: {
          ...found,
          // Without these likes nobody would have looked here, or there is nothing left to say.
          seeds: [...new Set([...found.seeds, ...seeds])],
          score: judgement.score(release),
        },
      };
    };

    const put = Effect.fnUntraced(function* (picks: ReadonlyArray<Pick>) {
      const added = new Set(yield* stock(picks, planned));
      for (const { origin, sleeve } of picks) {
        if (!added.has(sleeve.albumKey)) continue;
        placed.push(sleeve.albumKey);
        if (origin.byMeaning) tally.byMeaning.add(sleeve.albumKey);
      }
    });

    for (const group of Array.chunksOf(candidates, AT_ONCE)) {
      if (placed.length >= goal || tally.hasStopped || (yield* Ref.get(taste)) !== planned) break;
      tally.lookups += group.length;
      const found = yield* Effect.forEach(
        group,
        (candidate) =>
          catalog.lookUp(candidate.release.source.releaseId).pipe(
            Effect.result,
            Effect.map((result) => ({ candidate, result })),
          ),
        { concurrency: AT_ONCE },
      );
      const ready: Array<Pick> = [];
      for (const { candidate, result } of found) {
        if (Result.isFailure(result)) {
          // A release that is gone is skipped. A catalog that is down ends the dig.
          if (result.failure._tag === "UpstreamUnavailable") {
            tally.problem = result.failure;
            tally.hasStopped = true;
          }
          continue;
        }
        const release = result.success;
        // The full record can name a master that the search result did not have.
        if (known.has(release) || judgement.isUnwanted(release)) continue;
        if (!isVinylAlbum(release) || !isAsSearched(release, candidate.path)) continue;
        if (candidate.path.isDirection === true && !answersPath(release)) continue;
        if (isBackAtTheLeader(release, candidate.path, listener)) continue;
        known.add(release);
        const pick = toPick(release, candidate);
        if (isComplete(release)) ready.push(pick);
        else if (release.coverUrl !== null) silent.push(pick);
      }
      yield* put(ready.slice(0, goal - placed.length));
    }
    const room = Math.min(MOST_SILENT - tally.silent, goal - placed.length);
    if (room > 0) {
      const before = placed.length;
      yield* put(silent.slice(0, room));
      tally.silent += placed.length - before;
    }
  });

  /** Puts off the next dig. The listener is told when it comes, so one that was due stays due. */
  const rest = Effect.fnUntraced(function* (failed: boolean) {
    const { length } = yield* Ref.updateAndGet(streak, (last) => ({
      failed,
      length: last.failed === failed ? last.length + 1 : 1,
    }));
    const wait = Duration.min(
      Duration.times(failed ? FIRST_RETRY : FIRST_REST, 2 ** Math.min(length - 1, 10)),
      LONGEST_WAIT,
    );
    yield* Ref.set(pause, { until: DateTime.addDuration(yield* DateTime.now, wait), failed });
    // The worker may be waiting without an end. This makes it look at the clock.
    yield* wake;
  });

  /**
   * One attempt. `null` means there was no need, and `"outdated"` that the taste
   * changed on the way. `isForced` digs even when the crate is full enough.
   */
  const attempt = Effect.fnUntraced(function* (isForced: boolean) {
    const { force, listener, overtakenBy, planned } = yield* change.withPermit(
      Effect.gen(function* () {
        // This looks at everything up to now, so it answers every wake-up up to now.
        yield* Queue.clear(wakeUps);
        yield* Ref.set(isNews, false);
        const listener = yield* listeners.listener;
        const isAsked = yield* Ref.getAndSet(asked, false);
        if (isForced || isAsked) yield* Ref.set(isUrgent, true);
        const force = isForced || isAsked || (yield* isLikeUnanswered(listener)) || (yield* Ref.get(owed));
        // Asked again each time: what made the last attempt urgent may be undone by now.
        const isAwaited =
          (yield* Ref.get(isUrgent)) || (yield* Ref.get(callers)) > 0 || (yield* isLookedForward(listener));
        yield* isAwaited ? wanted.open : wanted.close;
        // Kept until a dig has ended, so one that is cut short is not forgotten.
        if (force) yield* Ref.set(owed, true);
        return {
          force,
          listener,
          overtakenBy: yield* Ref.get(overtaken),
          planned: yield* Ref.get(taste),
        };
      }),
    );
    const waiting = countFresh(listener);
    if (!force && waiting >= LOW) {
      yield* Ref.set(pause, null);
      return null;
    }
    const goal = Math.max(FULL - waiting, force ? FRESH : 0);
    const tally: Tally = {
      silent: 0,
      placed: [],
      byMeaning: new Set(),
      looked: 0,
      lookedByMeaning: 0,
      lookups: 0,
      problem: null,
      hasStopped: false,
      trouble: null,
    };

    /** Searches some paths, then looks up the best finds until there is enough. */
    const follow = Effect.fnUntraced(function* (
      paths: ReadonlyArray<SearchPath>,
      enough: number,
      lookups: number,
    ) {
      if (paths.length === 0 || tally.hasStopped || tally.placed.length >= enough) return;
      const found = yield* search(paths, tally);
      const current = yield* listeners.listener;
      const byMeaning = new Set(found.filter(({ finds }) => finds.byMeaning).map(({ path }) => path));
      // What the first part of this dig added is no news to the second.
      const now = { ...listener, waiting: current.waiting };
      const candidates = chooseCandidates(
        found.map(({ finds: { releases }, path }) => ({ path, releases })),
        now,
        judgementOf(listener),
        lookups - tally.lookups,
      );
      yield* enrich({ candidates, byMeaning, listener: now, goal: enough, planned }, tally);
    });
    const paths = planDig(listener, judgementOf(listener));
    const work = Effect.gen(function* () {
      // What the listener asked for comes first, so it is there before the rest is even searched.
      yield* follow(
        paths.filter(({ lane }) => lane === "asked"),
        Math.ceil(goal * ASKED_SHARE),
        Math.ceil(MOST_LOOKUPS * ASKED_SHARE),
      );
      yield* follow(
        paths.filter(({ lane }) => lane !== "asked"),
        goal,
        MOST_LOOKUPS,
      ).pipe(Effect.provideService(InBackground, wanted));
    });
    yield* Effect.raceFirst(work, Deferred.await(overtakenBy));
    const { byMeaning, placed } = tally;
    const problem = tally.problem === null ? null : sentence(tally.problem);
    // One step, so a change of taste comes either before all of this or after it.
    return yield* change.withPermit(
      Effect.gen(function* () {
        const isOutdated = (yield* Ref.get(taste)) !== planned;
        // A failing catalog is not asked again at once, whatever changed.
        if (isOutdated && problem === null) return "outdated" as const;
        yield* arrange();
        // Sorting lets go of what does not fit, so count what stayed.
        const kept = yield* present;
        const report: DigReport = {
          finishedAt: yield* DateTime.now,
          looked: tally.looked,
          added: placed.filter((albumKey) => kept.has(albumKey)).length,
          problem,
          meaning: catalog.hasMeaning
            ? {
                looked: tally.lookedByMeaning,
                added: [...byMeaning].filter((albumKey) => kept.has(albumKey)).length,
                problem: tally.trouble === null ? null : sentence(tally.trouble),
              }
            : null,
        };
        yield* listeners.logDig(report);
        const like = unansweredLike(listener);
        if (like !== undefined) yield* Ref.set(answered, like);
        const failed = tally.hasStopped || (report.added === 0 && problem !== null);
        if (failed || report.added === 0) yield* rest(failed);
        else {
          yield* Ref.set(streak, { failed: false, length: 0 });
          yield* Ref.set(pause, null);
          if (!isOutdated) yield* Ref.set(owed, false);
        }
        yield* Effect.logInfo(
          `A dig looked at ${report.looked} releases and added ${report.added}${problem === null ? "" : `. ${problem}`}`,
        );
        return report;
      }),
    );
  });

  /** One dig. The caller holds `turn`. */
  const digInTurn = Effect.fnUntraced(
    function* (force: boolean) {
      yield* Ref.set(digging, true);
      for (;;) {
        const outcome = yield* attempt(force).pipe(
          Effect.tapCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.void : rest(true))),
        );
        if (outcome !== "outdated") return outcome;
        yield* Effect.sleep(SETTLE);
      }
    },
    // A caller who leaves takes only their wait with them. The worker looks at what is left to do.
    Effect.onInterrupt(() =>
      Ref.get(isUrgent).pipe(
        Effect.flatMap((urgent) => (urgent ? Ref.set(asked, true) : Effect.void)),
        Effect.andThen(wake),
      ),
    ),
    Effect.ensuring(
      Ref.set(isUrgent, false).pipe(Effect.andThen(Ref.set(digging, false)), Effect.andThen(wanted.close)),
    ),
  );

  const work = Effect.gen(function* () {
    const paused = yield* Ref.get(pause);
    const nextWakeUp = Queue.take(wakeUps);
    yield* paused === null
      ? nextWakeUp
      : nextWakeUp.pipe(
          Effect.timeoutOption(
            Duration.millis(
              Math.max(0, DateTime.toEpochMillis(paused.until) - (yield* Clock.currentTimeMillis)),
            ),
          ),
        );
    yield* turn.withPermit(
      Effect.gen(function* () {
        // Read again here: a dig that someone waited for may have ended while this one waited its turn.
        const current = yield* Ref.get(pause);
        if (current === null && !(yield* Ref.get(isNews))) return;
        const isPaused =
          current !== null && (yield* Clock.currentTimeMillis) < DateTime.toEpochMillis(current.until);
        if (isPaused && !(yield* Ref.get(asked))) {
          // A new like is worth a try after a dig that found nothing, but not while the catalog is down.
          if (current.failed || !(yield* isLikeUnanswered(yield* listeners.listener))) return;
          yield* Ref.set(streak, { failed: false, length: 0 });
        }
        yield* digInTurn(false);
      }),
    );
  }).pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) => Effect.logError("A dig failed", cause),
    ),
  );

  // The notes may be from an earlier version, or from just before a crash. Nobody is reading one yet.
  yield* change
    .withPermit(
      Effect.gen(function* () {
        const dated = yield* crate.dated;
        if (dated.length > 0) yield* crate.correct(correctNotes(dated, yield* listeners.listener));
        yield* arrange("unread");
      }),
    )
    .pipe(Effect.catch((failure) => Effect.logWarning("The crate was not sorted at the start", failure)));
  yield* wake;
  yield* Effect.forkScoped(Effect.forever(work));

  return Digger.of({
    status: Effect.gen(function* () {
      return {
        digging:
          (yield* Ref.get(digging)) ||
          (yield* Ref.get(asked)) ||
          ((yield* Ref.get(pause)) === null && (yield* Queue.size(wakeUps)) > 0),
        last: yield* listeners.lastDig,
        nextTryAt: (yield* Ref.get(pause))?.until ?? null,
      };
    }),
    topUp: wake,
    // Not interruptible: a caller who leaves must not leave a saved change without its sorting.
    follow: (vote) =>
      change.withPermit(
        Effect.gen(function* () {
          const result = yield* vote;
          // The vote is saved by now. A crate that could not be sorted is no reason to call it lost.
          yield* arrange("unread").pipe(
            Effect.catch((failure) => Effect.logWarning("The crate was not sorted after a vote", failure)),
            Effect.ensuring(wake),
          );
          // What the running dig finds may be next now, or the dig that answers a like has to wait for it.
          if (yield* Ref.get(digging)) {
            yield* listeners.listener.pipe(
              Effect.flatMap(isLookedForward),
              Effect.flatMap((isAwaited) => (isAwaited ? hurry : Effect.void)),
              Effect.ignore,
            );
          }
          return result;
        }).pipe(Effect.uninterruptible),
      ),
    start: Ref.set(asked, true).pipe(Effect.andThen(hurry), Effect.andThen(wake)),
    retune: (work, dig, front) =>
      change.withPermit(
        Effect.gen(function* () {
          yield* Ref.update(taste, (version) => version + 1);
          yield* Deferred.succeed(yield* Ref.getAndSet(overtaken, yield* Deferred.make<void>()), undefined);
          const result = yield* work;
          if (dig === "always") {
            yield* Ref.set(owed, true);
            // Finding nothing under the old taste says nothing about the new one.
            yield* Ref.update(pause, (current) => (current?.failed === true ? current : null));
            yield* Ref.update(streak, (last) => (last.failed ? last : { failed: false, length: 0 }));
          }
          yield* arrange(front).pipe(Effect.ensuring(wake));
          return result;
        }).pipe(Effect.uninterruptible),
      ),
    dig: Effect.fn("Digger.dig")((force: boolean) =>
      Effect.acquireUseRelease(
        Ref.update(callers, (count) => count + 1),
        () => Effect.andThen(hurry, turn.withPermit(digInTurn(force))),
        () => Ref.update(callers, (count) => count - 1),
      ),
    ),
    place: Effect.fn("Digger.place")(function* (releaseId: ReleaseId, note: string) {
      const release = yield* catalog.lookUp(releaseId);
      const added = yield* change.withPermit(
        Effect.gen(function* () {
          const listener = yield* listeners.listener;
          const isRefused = !isVinylAlbum(release) || judgementOf(listener).isUnwanted(release);
          if (isRefused || knownAlbums(listener).has(release)) return false;
          const evidence = ["Picked by the agent, in a conversation"];
          yield* crate.stock([
            {
              sleeve: { albumKey: albumKeyOf(release.source), release, note, evidence, lane: "asked" },
              origin: {
                lane: "asked",
                query: "",
                seeds: [],
                score: 0,
                direction: null,
                thread: null,
                own: { note, evidence },
                byMeaning: false,
              },
            },
          ]);
          yield* arrange();
          return (yield* present).has(albumKeyOf(release.source));
        }),
      );
      return { added, title: release.title };
    }),
  });
});

/** The digger. It works in the background until the service stops. */
export const DiggerLayer = Layer.effect(Digger, make);

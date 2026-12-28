import {
  albumKeyOf,
  type AlbumKey,
  type DigReport,
  type Release,
  type ReleaseId,
  type UpstreamUnavailable,
} from "@picky/contracts";
import {
  Array,
  Cause,
  Clock,
  DateTime,
  Duration,
  Effect,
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
  isAsSearched,
  isComplete,
  isVinylAlbum,
} from "./crate-order.ts";
import { writeNote } from "./notes.ts";
import { describeQuery, planDig, type SearchPath } from "./plan.ts";
import { CrateStore, Digger, ListenerStore, type Pick, ReleaseCatalog } from "./ports.ts";
import { judgementOf, knownAlbums, type Listener } from "./taste.ts";

/** Picky aims for this many records nobody has judged. */
const FULL = 12;
/** Below this many it looks for more by itself. */
const LOW = 6;
/** A dig that was asked for adds at least this many. */
const FRESH = 6;
/** Release lookups in one dig. Discogs allows 60 requests a minute. */
const MOST_LOOKUPS = 22;
const AT_ONCE = 3;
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

/** Whether the listener liked something and nothing that waits follows from a like yet. */
const isUninformed = ({ grounded, votes, waiting }: Listener) =>
  grounded === 0 && waiting.length < FULL + FRESH && votes.some(({ verdict }) => verdict === "like");

const make = Effect.gen(function* () {
  const crate = yield* CrateStore;
  const listeners = yield* ListenerStore;
  const catalog = yield* ReleaseCatalog;

  // What is left to do is state, not messages: a wake-up can be lost or doubled
  // without harm, because each dig decides what it owes once it has its turn.
  const wakeUps = yield* Queue.sliding<void>(1);
  const wake = Effect.asVoid(Queue.offer(wakeUps, undefined));
  const turn = yield* Semaphore.make(1);
  const digging = yield* Ref.make(false);
  /** Held while a vote or a change of taste is made, and while a dig adds records. Taken after `turn`. */
  const change = yield* Semaphore.make(1);
  /** Goes up with each change of taste. A dig that was planned under an earlier one adds nothing. */
  const taste = yield* Ref.make(0);
  /** A dig is due however full the crate is. It stays due until one has added something. */
  const owed = yield* Ref.make(false);
  /** The listener asked for a dig now, so a pause does not hold it back. */
  const asked = yield* Ref.make(false);
  const pause = yield* Ref.make<Pause | null>(null);
  /** Digs in a row that added nothing. */
  const fruitless = yield* Ref.make(0);

  /** Sorts the crate. The caller holds `change`. */
  const arrange = Effect.gen(function* () {
    const listener = yield* listeners.listener;
    const { order, remove } = arrangeCrate(listener, judgementOf(listener));
    yield* crate.arrange(order, remove);
  });

  const waitingKeys = listeners.listener.pipe(
    Effect.map(({ waiting }) => new Set(waiting.map(({ albumKey }) => albumKey))),
  );

  /** Adds records, unless the taste they were chosen for has changed. Then it returns `null`. */
  const stock = (picks: ReadonlyArray<Pick>, planned: number) =>
    change.withPermit(
      Effect.gen(function* () {
        return (yield* Ref.get(taste)) === planned ? yield* crate.stock(picks) : null;
      }),
    );

  const search = (paths: ReadonlyArray<SearchPath>) =>
    Effect.forEach(
      paths,
      (path) =>
        catalog.find(path.query).pipe(
          Effect.result,
          Effect.map((result) => ({ path, result })),
        ),
      { concurrency: AT_ONCE },
    );

  /** Looks up finalists a few at a time and puts the good ones in the crate as they come. */
  const enrich = Effect.fnUntraced(function* (
    candidates: ReadonlyArray<Candidate>,
    listener: Listener,
    goal: number,
    planned: number,
  ) {
    const judgement = judgementOf(listener);
    const known = knownAlbums(listener);
    const silent: Array<Pick> = [];
    const placed: Array<AlbumKey> = [];
    let added = 0;
    let problem: string | null = null;

    const toPick = (release: Release, { path }: Candidate): Pick => {
      const { evidence, note, seeds } = writeNote(release, path, listener, judgement);
      return {
        sleeve: { albumKey: albumKeyOf(release.source), release, note, evidence, lane: path.lane },
        origin: {
          lane: path.lane,
          query: describeQuery(path.query),
          seeds,
          score: judgement.score(release),
        },
      };
    };

    for (const group of Array.chunksOf(candidates, AT_ONCE)) {
      if (added >= goal || problem !== null || (yield* Ref.get(taste)) !== planned) break;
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
          if (result.failure._tag === "UpstreamUnavailable") problem = sentence(result.failure);
          continue;
        }
        const release = result.success;
        // The full record can name a master that the search result did not have.
        if (known.has(release) || judgement.isUnwanted(release)) continue;
        if (!isVinylAlbum(release) || !isAsSearched(release, candidate.path)) continue;
        known.add(release);
        const pick = toPick(release, candidate);
        if (isComplete(release)) ready.push(pick);
        else if (release.coverUrl !== null) silent.push(pick);
      }
      const picks = ready.slice(0, goal - added);
      placed.push(...picks.map(({ sleeve }) => sleeve.albumKey));
      added += (yield* stock(picks, planned)) ?? 0;
    }
    if (added < goal) {
      const picks = silent.slice(0, Math.min(MOST_SILENT, goal - added));
      placed.push(...picks.map(({ sleeve }) => sleeve.albumKey));
      yield* stock(picks, planned);
    }
    return { placed, problem };
  });

  /** Puts off the next dig. The listener is told when it comes, so one that was due stays due. */
  const rest = Effect.fnUntraced(function* (force: boolean, failed: boolean) {
    const count = yield* Ref.updateAndGet(fruitless, (count) => count + 1);
    const wait = Duration.min(
      Duration.times(failed ? FIRST_RETRY : FIRST_REST, 2 ** Math.min(count - 1, 10)),
      LONGEST_WAIT,
    );
    if (force) yield* Ref.set(owed, true);
    yield* Ref.set(pause, { until: DateTime.addDuration(yield* DateTime.now, wait), failed });
    // The worker may be waiting without an end. This makes it look at the clock.
    yield* wake;
  });

  /**
   * One attempt. `null` means there was no need, and `"outdated"` that the taste
   * changed on the way. `wanted` digs even when the crate is full enough.
   */
  const attempt = Effect.fnUntraced(function* (wanted: boolean) {
    const { isOwed, listener, planned } = yield* change.withPermit(
      Effect.all({ listener: listeners.listener, planned: Ref.get(taste), isOwed: Ref.get(owed) }),
    );
    const force = wanted || isOwed;
    const waiting = listener.waiting.length;
    if (!force && waiting >= LOW && !isUninformed(listener)) {
      yield* Ref.set(pause, null);
      return null;
    }
    const judgement = judgementOf(listener);
    const finds = yield* search(planDig(listener, judgement));
    const releases = finds.flatMap(({ path, result }) =>
      Result.isSuccess(result) ? [{ path, releases: result.success }] : [],
    );
    const [failure] = finds.flatMap(({ result }) => (Result.isFailure(result) ? [result.failure] : []));
    const goal = Math.max(FULL - waiting, force || waiting >= LOW ? FRESH : 0);
    const candidates = chooseCandidates(releases, listener, judgement, MOST_LOOKUPS);
    const { placed, problem: stopped } = yield* enrich(candidates, listener, goal, planned);
    const problem = stopped ?? (failure === undefined ? null : sentence(failure));
    // One step, so a change of taste comes either before all of this or after it.
    return yield* change.withPermit(
      Effect.gen(function* () {
        const isOutdated = (yield* Ref.get(taste)) !== planned;
        // A failing catalog is not asked again at once, whatever changed.
        if (isOutdated && problem === null) return "outdated" as const;
        yield* arrange;
        // Sorting lets go of what does not fit, so count what stayed.
        const kept = yield* waitingKeys;
        const report: DigReport = {
          finishedAt: yield* DateTime.now,
          looked: releases.reduce((sum, { releases: { length } }) => sum + length, 0),
          added: placed.filter((albumKey) => kept.has(albumKey)).length,
          problem,
        };
        yield* listeners.logDig(report);
        const failed = stopped !== null || (report.added === 0 && problem !== null);
        if (failed || report.added === 0) yield* rest(force, failed);
        else {
          yield* Ref.set(fruitless, 0);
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
      let wanted = force;
      for (;;) {
        if (yield* Ref.getAndSet(asked, false)) wanted = true;
        const outcome = yield* attempt(wanted).pipe(
          Effect.tapCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.void : rest(wanted, true))),
        );
        if (outcome !== "outdated") return outcome;
        yield* Effect.sleep(SETTLE);
      }
    },
    Effect.ensuring(Ref.set(digging, false)),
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
        const isPaused =
          current !== null && (yield* Clock.currentTimeMillis) < DateTime.toEpochMillis(current.until);
        if (isPaused && !(yield* Ref.get(asked))) return;
        yield* digInTurn(false);
      }),
    );
  }).pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) => Effect.logError("A dig failed", cause),
    ),
  );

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
    follow: (vote) =>
      change.withPermit(
        Effect.gen(function* () {
          const result = yield* vote;
          // The vote is saved by now. A crate that could not be sorted is no reason to call it lost.
          yield* arrange.pipe(
            Effect.catch((failure) => Effect.logWarning("The crate was not sorted after a vote", failure)),
            Effect.ensuring(wake),
          );
          return result;
        }),
      ),
    start: Ref.set(asked, true).pipe(Effect.andThen(wake)),
    retune: (work, dig) =>
      change.withPermit(
        Effect.gen(function* () {
          yield* Ref.update(taste, (version) => version + 1);
          const result = yield* work;
          if (dig === "always") {
            yield* Ref.set(owed, true);
            // Finding nothing under the old taste says nothing about the new one.
            yield* Ref.update(pause, (current) => (current?.failed === true ? current : null));
          }
          yield* arrange.pipe(Effect.ensuring(wake));
          return result;
        }),
      ),
    dig: Effect.fn("Digger.dig")((force: boolean) => turn.withPermit(digInTurn(force))),
    place: Effect.fn("Digger.place")(function* (releaseId: ReleaseId, note: string) {
      const release = yield* catalog.lookUp(releaseId);
      const added = yield* change.withPermit(
        Effect.gen(function* () {
          const listener = yield* listeners.listener;
          const isRefused = !isVinylAlbum(release) || judgementOf(listener).isUnwanted(release);
          if (isRefused || knownAlbums(listener).has(release)) return false;
          yield* crate.stock([
            {
              sleeve: {
                albumKey: albumKeyOf(release.source),
                release,
                note,
                evidence: ["Picked by the agent, in a conversation"],
                lane: "asked",
              },
              origin: null,
            },
          ]);
          yield* arrange;
          return (yield* waitingKeys).has(albumKeyOf(release.source));
        }),
      );
      return { added, title: release.title };
    }),
  });
});

/** The digger. It works in the background until the service stops. */
export const DiggerLayer = Layer.effect(Digger, make);

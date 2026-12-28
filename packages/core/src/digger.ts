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
  /** Held while a vote or a change of taste is made, and while a dig adds records. Taken after `turn`. */
  const change = yield* Semaphore.make(1);
  /** Goes up with each change of taste. A dig that was planned under an earlier one adds nothing. */
  const taste = yield* Ref.make(0);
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

  /** Sorts the crate. The caller holds `change`. */
  const arrange = Effect.gen(function* () {
    const listener = yield* listeners.listener;
    const { order, remove } = arrangeCrate(listener, judgementOf(listener));
    yield* crate.arrange(order, remove);
  });

  /** The records that are in the crate, or were until the listener judged them. */
  const present = listeners.listener.pipe(
    Effect.map(({ votes, waiting }) => new Set([...waiting, ...votes].map(({ albumKey }) => albumKey))),
  );

  const isLikeUnanswered = Effect.fnUntraced(function* (listener: Listener) {
    const like = unansweredLike(listener);
    return like !== undefined && like !== (yield* Ref.get(answered));
  });

  /** Adds records and returns the new ones. None, when the taste they were chosen for has changed. */
  const stock = (picks: ReadonlyArray<Pick>, planned: number) =>
    change.withPermit(
      Effect.gen(function* () {
        return (yield* Ref.get(taste)) === planned ? yield* crate.stock(picks) : [];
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
      if (placed.length >= goal || problem !== null || (yield* Ref.get(taste)) !== planned) break;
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
      placed.push(...(yield* stock(ready.slice(0, goal - placed.length), planned)));
    }
    const room = Math.min(MOST_SILENT, goal - placed.length);
    if (room > 0) placed.push(...(yield* stock(silent.slice(0, room), planned)));
    return { placed, problem };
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
   * changed on the way. `wanted` digs even when the crate is full enough.
   */
  const attempt = Effect.fnUntraced(function* (wanted: boolean) {
    const { force, listener, planned } = yield* change.withPermit(
      Effect.gen(function* () {
        // This looks at everything up to now, so it answers every wake-up up to now.
        yield* Queue.clear(wakeUps);
        yield* Ref.set(isNews, false);
        const listener = yield* listeners.listener;
        const isAsked = yield* Ref.getAndSet(asked, false);
        if (wanted || isAsked) yield* Ref.set(isUrgent, true);
        const force = wanted || isAsked || (yield* Ref.get(owed)) || (yield* isLikeUnanswered(listener));
        // Kept until a dig has ended, so one that is cut short is not forgotten.
        if (force) yield* Ref.set(owed, true);
        return { force, listener, planned: yield* Ref.get(taste) };
      }),
    );
    const waiting = listener.waiting.length;
    if (!force && waiting >= LOW) {
      yield* Ref.set(pause, null);
      return null;
    }
    const judgement = judgementOf(listener);
    const finds = yield* search(planDig(listener, judgement));
    const releases = finds.flatMap(({ path, result }) =>
      Result.isSuccess(result) ? [{ path, releases: result.success }] : [],
    );
    const [failure] = finds.flatMap(({ result }) => (Result.isFailure(result) ? [result.failure] : []));
    const goal = Math.max(FULL - waiting, force ? FRESH : 0);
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
        const kept = yield* present;
        const report: DigReport = {
          finishedAt: yield* DateTime.now,
          looked: releases.reduce((sum, { releases: { length } }) => sum + length, 0),
          added: placed.filter((albumKey) => kept.has(albumKey)).length,
          problem,
        };
        yield* listeners.logDig(report);
        const like = unansweredLike(listener);
        if (like !== undefined) yield* Ref.set(answered, like);
        const failed = stopped !== null || (report.added === 0 && problem !== null);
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
    Effect.ensuring(Ref.set(isUrgent, false).pipe(Effect.andThen(Ref.set(digging, false)))),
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
          yield* arrange.pipe(
            Effect.catch((failure) => Effect.logWarning("The crate was not sorted after a vote", failure)),
            Effect.ensuring(wake),
          );
          return result;
        }).pipe(Effect.uninterruptible),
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
            yield* Ref.update(streak, (last) => (last.failed ? last : { failed: false, length: 0 }));
          }
          yield* arrange.pipe(Effect.ensuring(wake));
          return result;
        }).pipe(Effect.uninterruptible),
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
          return (yield* present).has(albumKeyOf(release.source));
        }),
      );
      return { added, title: release.title };
    }),
  });
});

/** The digger. It works in the background until the service stops. */
export const DiggerLayer = Layer.effect(Digger, make);

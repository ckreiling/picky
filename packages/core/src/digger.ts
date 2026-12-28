import {
  albumKeyOf,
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

interface Request {
  /** Dig even when the crate is full enough. */
  readonly force: boolean;
  /** Dig even when the catalog failed a moment ago. Only for a listener who asks for it. */
  readonly now: boolean;
}

/** A break between digs, and the dig that follows it. */
interface Pause {
  readonly until: DateTime.Utc;
  readonly force: boolean;
  /** The last dig failed. Otherwise it worked and found nothing new, which a change of taste can fix. */
  readonly failed: boolean;
}

interface Outcome {
  readonly report: DigReport;
  readonly failed: boolean;
}

/** Whether the crate was filled before the first like, so nothing in it follows from one yet. */
const isUninformed = ({ votes, waiting }: Listener) =>
  waiting.length < FULL + FRESH &&
  votes.some(({ verdict }) => verdict === "like") &&
  waiting.every(({ lane }) => lane === "start" || lane === "wildcard");

const make = Effect.gen(function* () {
  const crate = yield* CrateStore;
  const listeners = yield* ListenerStore;
  const catalog = yield* ReleaseCatalog;

  const requests = yield* Queue.unbounded<Request>();
  const turn = yield* Semaphore.make(1);
  const digging = yield* Ref.make(false);
  /** Held while the taste changes and while a dig adds records, so neither sees half of the other. */
  const change = yield* Semaphore.make(1);
  /** Goes up with each change of taste. A dig that was planned under an earlier one adds nothing. */
  const taste = yield* Ref.make(0);
  /** Digs in a row that added nothing. */
  const fruitless = yield* Ref.make(0);
  const pause = yield* Ref.make<Pause | null>(null);

  /** Sorts the crate. The caller holds `change`. */
  const arrange = Effect.gen(function* () {
    const listener = yield* listeners.listener;
    const { order, remove } = arrangeCrate(listener, judgementOf(listener));
    yield* crate.arrange(order, remove);
  });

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
      added += (yield* stock(ready.slice(0, goal - added), planned)) ?? 0;
    }
    if (added < goal) {
      added += (yield* stock(silent.slice(0, Math.min(MOST_SILENT, goal - added)), planned)) ?? 0;
    }
    return { added, problem };
  });

  /** One attempt. `null` means there was no need, `"outdated"` that the taste changed on the way. */
  const attempt = Effect.fnUntraced(function* (force: boolean) {
    const { listener, planned } = yield* change.withPermit(
      Effect.all({ listener: listeners.listener, planned: Ref.get(taste) }),
    );
    const waiting = listener.waiting.length;
    if (!force && waiting >= LOW && !isUninformed(listener)) return null;
    const judgement = judgementOf(listener);
    const finds = yield* search(planDig(listener, judgement));
    const releases = finds.flatMap(({ path, result }) =>
      Result.isSuccess(result) ? [{ path, releases: result.success }] : [],
    );
    const [failure] = finds.flatMap(({ result }) => (Result.isFailure(result) ? [result.failure] : []));
    const goal = Math.max(FULL - waiting, force || waiting >= LOW ? FRESH : 0);
    const candidates = chooseCandidates(releases, listener, judgement, MOST_LOOKUPS);
    const { added, problem: stopped } = yield* enrich(candidates, listener, goal, planned);
    const problem = stopped ?? (failure === undefined ? null : sentence(failure));
    // A failing catalog is not asked again at once, whatever changed.
    if (problem === null && (yield* Ref.get(taste)) !== planned) return "outdated" as const;
    yield* change.withPermit(arrange);
    const report: DigReport = {
      finishedAt: yield* DateTime.now,
      looked: releases.reduce((sum, { releases: { length } }) => sum + length, 0),
      added,
      problem,
    };
    yield* listeners.logDig(report);
    yield* Effect.logInfo(
      `A dig looked at ${report.looked} releases and added ${added}${problem === null ? "" : `. ${problem}`}`,
    );
    return { report, failed: stopped !== null || (added === 0 && problem !== null) } satisfies Outcome;
  });

  /** Plans the next dig after one that failed or found nothing, and lets the worker know. */
  const rest = Effect.fnUntraced(function* (force: boolean, failed: boolean) {
    const count = yield* Ref.updateAndGet(fruitless, (count) => count + 1);
    const wait = Duration.min(
      Duration.times(failed ? FIRST_RETRY : FIRST_REST, 2 ** Math.min(count - 1, 10)),
      LONGEST_WAIT,
    );
    yield* Ref.set(pause, { until: DateTime.addDuration(yield* DateTime.now, wait), force, failed });
    // The worker may be waiting for a request without an end. This one makes it look at the clock.
    yield* Queue.offer(requests, { force: false, now: false });
  });

  /** One dig, started by the worker or by a caller who waits, with what has to happen after it. */
  const dig = Effect.fn("Digger.dig")((force: boolean) =>
    turn.withPermit(
      Effect.gen(function* () {
        yield* Ref.set(digging, true);
        let outcome = yield* attempt(force);
        while (outcome === "outdated") {
          yield* Effect.sleep(SETTLE);
          outcome = yield* attempt(force);
        }
        if (outcome === null) {
          yield* Ref.set(pause, null);
          return null;
        }
        const { failed, report } = outcome;
        if (failed || report.added === 0) {
          // A retry after a failure owes the listener the same dig. A second empty one can wait for need.
          yield* rest(force && failed, failed);
        } else {
          yield* Ref.set(fruitless, 0);
          yield* Ref.set(pause, null);
        }
        return report;
      }).pipe(
        Effect.tapCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.void : rest(force, true))),
        Effect.ensuring(Ref.set(digging, false)),
      ),
    ),
  );

  /** Waits for a request, or for the end of the pause. */
  const nextRequest = Effect.gen(function* () {
    const paused = yield* Ref.get(pause);
    if (paused === null) return yield* Queue.take(requests);
    const wait = Math.max(0, DateTime.toEpochMillis(paused.until) - (yield* Clock.currentTimeMillis));
    return yield* Queue.take(requests).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(wait),
        orElse: () => Effect.succeed<Request>({ force: false, now: false }),
      }),
    );
  });

  const work = Effect.gen(function* () {
    const first = yield* nextRequest;
    // Several requests that came during one dig are answered by the next one.
    const all = [first, ...(yield* Queue.clear(requests))];
    const force = all.some((request) => request.force);
    const paused = yield* Ref.get(pause);
    if (paused !== null && !all.some((request) => request.now)) {
      const isOver = (yield* Clock.currentTimeMillis) >= DateTime.toEpochMillis(paused.until);
      if (!isOver && (paused.failed || !force)) {
        // Not now, but not forgotten either.
        if (force) yield* Ref.update(pause, (current) => current && { ...current, force: true });
        return;
      }
    }
    yield* dig(force || paused?.force === true);
  }).pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) => Effect.logError("A dig failed", cause),
    ),
  );

  const topUp = Effect.asVoid(Queue.offer(requests, { force: false, now: false }));

  yield* topUp;
  yield* Effect.forkScoped(Effect.forever(work));

  return Digger.of({
    status: Effect.gen(function* () {
      return {
        digging: (yield* Ref.get(digging)) || (yield* Queue.size(requests)) > 0,
        last: yield* listeners.lastDig,
        nextTryAt: (yield* Ref.get(pause))?.until ?? null,
      };
    }),
    topUp,
    // The vote is saved by now. A crate that could not be sorted is no reason to call it lost.
    follow: change.withPermit(arrange).pipe(
      Effect.catch((failure) => Effect.logWarning("The crate was not sorted after a vote", failure)),
      Effect.andThen(topUp),
    ),
    start: Effect.asVoid(Queue.offer(requests, { force: true, now: true })),
    retune: (work, dig) =>
      change.withPermit(
        Effect.gen(function* () {
          yield* Ref.update(taste, (version) => version + 1);
          const result = yield* work;
          yield* arrange.pipe(
            Effect.ensuring(Queue.offer(requests, { force: dig === "always", now: false })),
          );
          return result;
        }),
      ),
    dig,
    place: Effect.fn("Digger.place")(function* (releaseId: ReleaseId, note: string) {
      const release = yield* catalog.lookUp(releaseId);
      const added = yield* change.withPermit(
        Effect.gen(function* () {
          if (knownAlbums(yield* listeners.listener).has(release)) return 0;
          const count = yield* crate.stock([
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
          return count;
        }),
      );
      return { added: added > 0, title: release.title };
    }),
  });
});

/** The digger. It works in the background until the service stops. */
export const DiggerLayer = Layer.effect(Digger, make);

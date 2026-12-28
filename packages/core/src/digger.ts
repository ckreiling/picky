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

import { arrangeCrate, type Candidate, chooseCandidates, isAsSearched, isComplete } from "./crate-order.ts";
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
/** After a dig that found nothing new, votes alone do not start another for this long. */
const REST = Duration.minutes(5);
const FIRST_RETRY = Duration.seconds(45);
const LAST_RETRY = Duration.minutes(30);

const sentence = (failure: UpstreamUnavailable) => failure.message;

interface Request {
  readonly force: boolean;
}

const make = Effect.gen(function* () {
  const crate = yield* CrateStore;
  const listeners = yield* ListenerStore;
  const catalog = yield* ReleaseCatalog;

  const requests = yield* Queue.unbounded<Request>();
  const turn = yield* Semaphore.make(1);
  const digging = yield* Ref.make(false);
  /** Goes up when the taste changes, so a dig that was planned before can stop early. */
  const taste = yield* Ref.make(0);
  const failures = yield* Ref.make(0);
  const nextTryAt = yield* Ref.make<DateTime.Utc | null>(null);

  const arrange = Effect.gen(function* () {
    const listener = yield* listeners.listener;
    const { order, remove } = arrangeCrate(listener, judgementOf(listener));
    yield* crate.arrange(order, remove);
  });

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
  ) {
    const judgement = judgementOf(listener);
    const known = knownAlbums(listener);
    const planned = yield* Ref.get(taste);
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
        if (!isAsSearched(release, candidate.path)) continue;
        known.add(release);
        const pick = toPick(release, candidate);
        if (isComplete(release)) ready.push(pick);
        else if (release.coverUrl !== null) silent.push(pick);
      }
      added += yield* crate.stock(ready.slice(0, goal - added));
    }
    if (added < goal && (yield* Ref.get(taste)) === planned) {
      added += yield* crate.stock(silent.slice(0, Math.min(MOST_SILENT, goal - added)));
    }
    return { added, problem };
  });

  const run = Effect.fnUntraced(function* (force: boolean) {
    const listener = yield* listeners.listener;
    const waiting = listener.waiting.length;
    if (!force && waiting >= LOW) return null;
    const judgement = judgementOf(listener);
    const finds = yield* search(planDig(listener, judgement));
    const releases = finds.flatMap(({ path, result }) =>
      Result.isSuccess(result) ? [{ path, releases: result.success }] : [],
    );
    const failed = finds.flatMap(({ result }) => (Result.isFailure(result) ? [result.failure] : []));
    const goal = Math.max(FULL - waiting, force ? FRESH : 0);
    const candidates = chooseCandidates(releases, listener, judgement, MOST_LOOKUPS);
    const { added, problem } = yield* enrich(candidates, listener, goal);
    yield* arrange;
    const [failure] = failed;
    const report: DigReport = {
      finishedAt: yield* DateTime.now,
      looked: releases.reduce((sum, { releases: { length } }) => sum + length, 0),
      added,
      problem: problem ?? (failure === undefined ? null : sentence(failure)),
    };
    yield* listeners.logDig(report);
    yield* Effect.logInfo(
      `A dig looked at ${report.looked} releases and added ${added}${report.problem === null ? "" : `. ${report.problem}`}`,
    );
    return report;
  });

  /** One dig, with the bookkeeping for trying again later. */
  const dig = Effect.fn("Digger.dig")((force: boolean) =>
    turn.withPermit(
      Effect.gen(function* () {
        const report = yield* run(force).pipe(
          (work) => Ref.set(digging, true).pipe(Effect.andThen(work)),
          Effect.ensuring(Ref.set(digging, false)),
        );
        if (report === null) return report;
        const stuck = report.added === 0 && report.problem !== null;
        if (!stuck) {
          yield* Ref.set(failures, 0);
          yield* Ref.set(nextTryAt, null);
          return report;
        }
        const count = yield* Ref.updateAndGet(failures, (count) => count + 1);
        const wait = Duration.min(Duration.times(FIRST_RETRY, 2 ** (count - 1)), LAST_RETRY);
        yield* Ref.set(nextTryAt, DateTime.addDuration(yield* DateTime.now, wait));
        return report;
      }),
    ),
  );

  /** Whether the last dig came back with nothing so recently that another would too. */
  const isResting = Effect.gen(function* () {
    if ((yield* Ref.get(nextTryAt)) !== null) return true;
    const last = yield* listeners.lastDig;
    if (last === null || last.added > 0 || last.problem !== null) return false;
    const now = yield* Clock.currentTimeMillis;
    return now - DateTime.toEpochMillis(last.finishedAt) < Duration.toMillis(REST);
  });

  /** Waits for a request, or for the time to try again after a failed dig. */
  const nextRequest = Effect.gen(function* () {
    const retryAt = yield* Ref.get(nextTryAt);
    if (retryAt === null) return yield* Queue.take(requests);
    const wait = Math.max(0, DateTime.toEpochMillis(retryAt) - (yield* Clock.currentTimeMillis));
    return yield* Queue.take(requests).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(wait),
        orElse: () => Ref.set(nextTryAt, null).pipe(Effect.as({ force: false })),
      }),
    );
  });

  const work = Effect.gen(function* () {
    const first = yield* nextRequest;
    // Several requests that came during one dig are answered by the next one.
    const more = yield* Queue.clear(requests);
    const force = [first, ...more].some((request) => request.force);
    if (!force && (yield* isResting)) return;
    yield* dig(force);
  }).pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) => Effect.logError("A dig failed", cause).pipe(Effect.andThen(Effect.sleep("5 seconds"))),
    ),
  );

  yield* Queue.offer(requests, { force: false });
  yield* Effect.forkScoped(Effect.forever(work));

  return Digger.of({
    status: Effect.gen(function* () {
      return {
        digging: (yield* Ref.get(digging)) || (yield* Queue.size(requests)) > 0,
        last: yield* listeners.lastDig,
        nextTryAt: yield* Ref.get(nextTryAt),
      };
    }),
    topUp: Effect.asVoid(Queue.offer(requests, { force: false })),
    start: Effect.asVoid(Queue.offer(requests, { force: true })),
    retune: Effect.gen(function* () {
      yield* Ref.update(taste, (version) => version + 1);
      yield* arrange;
      yield* Queue.offer(requests, { force: true });
    }),
    dig,
    place: Effect.fn("Digger.place")(function* (releaseId: ReleaseId, note: string) {
      const release = yield* catalog.lookUp(releaseId);
      const listener = yield* listeners.listener;
      if (knownAlbums(listener).has(release)) return { added: false, title: release.title };
      const added = yield* crate.stock([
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
      return { added: added > 0, title: release.title };
    }),
  });
});

/** The digger. It works in the background until the service stops. */
export const DiggerLayer = Layer.effect(Digger, make);

import {
  albumKeyOf,
  type AlbumKey,
  type DigProgress,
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
  Option,
  Queue,
  Ref,
  Result,
  Semaphore,
} from "effect";

import {
  arrangeCrate,
  type Candidate,
  correctNotes,
  FOLLOWED,
  foundOf,
  isAsSearched,
  isBackAtTheLeader,
  isComplete,
  isStale,
  isVinylAlbum,
  makeChooser,
} from "./crate-order.ts";
import { writeNote } from "./notes.ts";
import { describeQuery, planDig, type SearchPath } from "./plan.ts";
import {
  CrateStore,
  Digger,
  type Errand,
  InBackground,
  ListenerStore,
  type Pick,
  ReleaseCatalog,
} from "./ports.ts";
import { judgementOf, knownAlbums, type Listener } from "./taste.ts";
import { isOn } from "./threads.ts";

/** Picky aims for this many records nobody has judged. */
const FULL = 12;
/** Below this many it looks for more by itself. */
const LOW = 6;
/** A dig that was asked for adds at least this many. */
const FRESH = 6;
/** In a full crate a like needs only a few that follow from it. */
const FEW = 3;
/** With a direction, this many of what waits should answer it. Below the second number Picky looks for more. */
const ANSWERS = 8;
const LOW_ANSWERS = 3;
/**
 * Of what a dig adds for a mood, this many places wait for the search by
 * meaning, which is slower than Discogs. Each has two lookups, because some
 * finds turn out not to be good enough.
 */
const MEANT = 3;
const LOOKUPS_EACH = 2;
/** What fits by its facts always has this many places, whatever else is looked for. */
const FACTUAL = 2;
/** How long the other finds wait for a search for the very name. Then they only leave places for it. */
const NAME_FIRST = Duration.seconds(1);
/** Release lookups in one dig. Discogs allows 60 requests a minute. */
const MOST_LOOKUPS = 22;
const AT_ONCE = 4;
/** The part of a dig's goal and lookups that what the listener asked for may take. */
const ASKED_SHARE = 0.7;
/** Records without a video that one dig may add. They have a Discogs link instead. */
const MOST_SILENT = 1;
/** How long to wait after a dig that failed, and after one that found nothing new. Doubles each time. */
const FIRST_RETRY = Duration.seconds(20);
const FIRST_REST = Duration.minutes(5);
const LONGEST_WAIT = Duration.minutes(30);
/** A dig that lost to a change of taste waits this long, in case more changes follow. */
const SETTLE = Duration.millis(400);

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

/** The same without what goes once enough else waits. A dig has to make up for those. */
const countStaying = (listener: Listener) => {
  const judgement = judgementOf(listener);
  return listener.waiting.filter((sleeve) => !sleeve.isAside && !isStale(sleeve, listener, judgement)).length;
};

/** Whether the listener looks for something, and not only away from something. */
const isSeeking = ({ direction }: Listener) => direction !== null && direction.reading.search !== "";

/** How many records that wait answer the direction. */
const countAnswers = (listener: Listener) => {
  const judgement = judgementOf(listener);
  return listener.waiting.filter((sleeve) => !sleeve.isAside && judgement.answers(sleeve)).length;
};

/** Whether a path looks for a direction by its facts alone. */
const isFactual = ({ isDirection, isMood, isName }: SearchPath) =>
  isDirection === true && isMood !== true && isName !== true;

/** The followed threads, newest first. */
const followedBy = ({ stances }: Listener) =>
  stances.filter(({ stance }) => stance === "more").map(({ thread }) => thread.id);

/** Whether enough waits from the thread that the path is for. */
const isThreadFull = ({ thread }: SearchPath, { waiting }: Listener) =>
  thread !== undefined &&
  waiting.filter(({ isAside, release }) => !isAside && isOn(release, thread)).length >= FOLLOWED;

/** How a waiting record was found, now that a search by meaning came close to it as well. */
const asMeant = (sleeve: Parameters<typeof foundOf>[0], text: string) => ({
  ...foundOf(sleeve),
  meantFor: text,
});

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
  /**
   * How much the part of the running dig matters that is not for a direction or
   * a followed thread. It may start in the background and become urgent.
   */
  const errand: Errand = { awaited: yield* Latch.make(false), asked: yield* Latch.make(false) };
  /** How many callers wait for a dig to end, or for their turn to dig. */
  const callers = yield* Ref.make(0);
  const ifDigging = (then: Effect.Effect<unknown>) =>
    Effect.flatMap(Ref.get(digging), (isDigging) => (isDigging ? Effect.asVoid(then) : Effect.void));
  /** Someone looks forward to the end of the running dig. */
  const hurry = ifDigging(errand.awaited.open);
  /** Someone asked for the whole dig, so nothing is kept back for what they ask next. */
  const demand = ifDigging(Effect.andThen(errand.awaited.open, errand.asked.open));
  /** Held while a vote or a change of taste is made, and while a dig adds records. Taken after `turn`. */
  const change = yield* Semaphore.make(1);
  /** Goes up with each change of taste. A dig that was planned under an earlier one adds nothing. */
  const taste = yield* Ref.make(0);
  /** The direction that the last dig found nothing for. Votes do not send Picky after it again. */
  const dry = yield* Ref.make<string | null>(null);
  /** The same, but a change of taste does not clear it. It only says what to look for first. */
  const wasDry = yield* Ref.make<string | null>(null);
  /** What the running dig did so far. */
  const progress = yield* Ref.make<DigProgress | null>(null);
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
  /** The threads that were followed when the last dig ended. A newer one is what the listener just asked for. */
  const followed = yield* Ref.make<ReadonlyArray<string>>(
    Option.match(yield* Effect.option(listeners.listener), { onNone: () => [], onSome: followedBy }),
  );
  /** The newest like that a dig has looked at. Each one gets a dig, but only one. */
  const answered = yield* Ref.make<VoteId | undefined>(undefined);

  /** The taste changes, so a dig under way starts over with the new one. */
  const turnAway = Effect.gen(function* () {
    yield* Ref.update(taste, (version) => version + 1);
    yield* Deferred.succeed(yield* Ref.getAndSet(overtaken, yield* Deferred.make<void>()), undefined);
  });

  /** Sorts the crate and brings its notes up to date. The caller holds `change`. */
  const arrange = Effect.fnUntraced(function* (front: "read" | "unread" = "read", isSettled = false) {
    const listener = yield* listeners.listener;
    const { notes, order, remove } = arrangeCrate(listener, judgementOf(listener), front, isSettled);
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

  /** Whether the crate has too little of what the direction asks for, as far as there is more to find. */
  const isShortOfAnswers = Effect.fnUntraced(function* (listener: Listener) {
    return (
      isSeeking(listener) &&
      listener.direction?.text !== (yield* Ref.get(dry)) &&
      countAnswers(listener) < LOW_ANSWERS
    );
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

  /**
   * Searches some paths and looks up the best finds a few at a time, as soon as
   * there are any. The good ones go in the crate as they come. It stops at
   * `goal` records, `lookups` lookups or the end of what was found, and gives
   * up what is still under way then. Says whether it could look everywhere.
   */
  const gather = Effect.fnUntraced(function* (
    options: {
      readonly paths: ReadonlyArray<SearchPath>;
      readonly listener: Listener;
      readonly goal: number;
      readonly lookups: number;
      readonly planned: number;
      /** Whether this is for what the listener asked, and not to fill up the crate. */
      readonly isAnswering: boolean;
    },
    tally: Tally,
  ) {
    const { goal, listener, lookups, paths, planned } = options;
    if (paths.length === 0 || goal <= 0 || tally.hasStopped) return !tally.hasStopped;
    const judgement = judgementOf(listener);
    const known = knownAlbums(listener);
    const chooser = makeChooser(listener, judgement);
    /** The paths that were answered by the search by meaning. */
    const byMeaning = new Set<SearchPath>();
    /** Looked up and turned away, because nothing spoke for them yet. A slower search may. */
    const doubtful: Array<{ readonly release: Release; readonly candidate: Candidate }> = [];
    const silent: Array<{ readonly release: Release; readonly candidate: Candidate }> = [];
    /** Opens when there may be something to look up, or nothing more to wait for. */
    const news = yield* Latch.make(false);
    /** Opens when there are enough. A lookup that was one too many is not waited for. */
    const enough = yield* Latch.make(false);
    const adding = yield* Semaphore.make(1);
    let isWhole = true;
    let placed = 0;
    let started = 0;
    let underway = 0;
    let searches = paths.length;
    // Something with the very name is worth more than anything close to it, so that search goes first.
    let names = paths.filter(({ isName }) => isName === true).length;
    let isPatient = true;
    const loseThePatience =
      names === 0
        ? Effect.never
        : Effect.sleep(NAME_FIRST).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                isPatient = false;
                return news.open;
              }),
            ),
            Effect.andThen(Effect.never),
          );

    // Only a search by meaning can answer a mood, so the finds by tag may not take all the places first.
    const kept = Math.min(MEANT, Math.ceil(goal / 2), Math.max(1, goal - FACTUAL));
    const forMood = {
      searches: paths.filter(({ isMood }) => isMood === true).length,
      placed: 0,
      started: 0,
      underway: 0,
    };
    const forNames = Math.max(
      0,
      Math.min(Math.ceil(goal / 2), goal - FACTUAL - (catalog.hasMeaning && forMood.searches > 0 ? kept : 0)),
    );
    // The search by meaning can be the faster one as well, and then leaves places for what fits by its facts.
    let factual = catalog.hasMeaning && forMood.searches > 0 ? paths.filter(isFactual).length : 0;
    const forFacts = Math.min(FACTUAL, Math.max(0, goal - kept - forNames));
    let isMoodOpen = catalog.hasMeaning && forMood.searches > 0;
    /** The next find to look up, as far as there is a place left for it. */
    const nextCandidate = (): Candidate | undefined => {
      const left = goal - placed;
      // One more than are still wanted, because some turn out not to be good enough.
      if ((names > 0 && isPatient) || underway > left) return undefined;
      const late = (names > 0 ? forNames : 0) + (factual > 0 ? forFacts : 0);
      const room = left - late;
      const free = lookups - started - late * LOOKUPS_EACH;
      if (late > 0 && (underway >= room || free <= 0)) return undefined;
      const held = isMoodOpen ? Math.max(0, kept - forMood.placed) : 0;
      if (held === 0) return chooser.next();
      const spare = free - Math.max(0, held * LOOKUPS_EACH - forMood.underway);
      if (underway - forMood.underway < room - held && spare > 0) return chooser.next();
      const candidate = chooser.next(true);
      if (candidate !== undefined || forMood.searches > 0 || forMood.underway > 0) return candidate;
      // Nothing more is to come by meaning, so the places are free again.
      isMoodOpen = false;
      return chooser.next();
    };

    const report = Effect.suspend(() =>
      Ref.set(progress, {
        looked: tally.looked,
        checked: tally.lookups,
        added: tally.placed.length,
        isAnswering: options.isAnswering,
      }),
    );

    const search = Effect.fnUntraced(function* (path: SearchPath) {
      const found = yield* catalog.find(path.query).pipe(
        Effect.tapError((failure) =>
          Effect.sync(() => {
            tally.problem ??= failure;
            isWhole = false;
          }),
        ),
        Effect.option,
      );
      searches -= 1;
      if (path.isName === true) names -= 1;
      if (isFactual(path)) factual -= 1;
      if (path.isMood === true) forMood.searches -= 1;
      if (found._tag === "Some") {
        const { outage, releases, trouble } = found.value;
        tally.looked += releases.length;
        if (found.value.byMeaning) {
          tally.lookedByMeaning += releases.length;
          byMeaning.add(path);
        }
        tally.trouble ??= trouble;
        // Another search stood in for it, and that one cannot find the same.
        if (trouble !== null || outage !== undefined) isWhole = false;
        if (outage !== undefined) tally.problem ??= outage;
        chooser.add(path, releases, found.value.byMeaning);
        if (path.isDirection === true && found.value.byMeaning) {
          const marked = yield* markMeant(chooser.meant());
          if (path.isMood === true) forMood.placed += marked;
          yield* reconsider;
        }
      }
      yield* report;
      yield* news.open;
    });

    /**
     * Keeps that a search by meaning came close to records that wait already.
     * Returns how many of those answer the direction. The slower search often
     * finds what the one by facts just added.
     */
    const markMeant = (isClose: (release: Release) => boolean) =>
      change.withPermit(
        Effect.gen(function* () {
          const text = listener.direction?.text;
          if (text === undefined || (yield* Ref.get(taste)) !== planned) return 0;
          const now = yield* listeners.listener;
          const marked = now.waiting
            .filter(({ isAside, release }) => !isAside && isClose(release))
            .map((sleeve) => ({ sleeve, found: asMeant(sleeve, text) }))
            .filter(({ found, sleeve }) => judgement.matchOf(sleeve.release, found) !== undefined);
          if (marked.length === 0) return 0;
          yield* crate.arrange(
            [],
            [],
            marked.map(({ found, sleeve: { albumKey, evidence, lane, note } }) => ({
              albumKey,
              evidence,
              found,
              lane,
              note,
            })),
          );
          yield* arrange();
          for (const { sleeve } of marked)
            if (tally.placed.includes(sleeve.albumKey)) tally.byMeaning.add(sleeve.albumKey);
          return marked.length;
        }).pipe(Effect.uninterruptible),
      );

    const isMeant = ({ path }: Candidate) => path.isMood === true && byMeaning.has(path);

    const answersPath = (release: Release, found: Pick["origin"]) =>
      judgement.matchOf(release, found) !== undefined;

    const toPick = (release: Release, candidate: Candidate): Pick => {
      const { path } = candidate;
      const isByMeaning = byMeaning.has(path);
      const direction = path.isDirection === true ? (listener.direction?.text ?? null) : null;
      const found = {
        lane: path.lane,
        query: isMeant(candidate)
          ? (listener.direction?.reading.moods.join(", ") ?? "")
          : isByMeaning
            ? path.query.text
            : describeQuery(path.query),
        direction,
        thread: path.thread ?? null,
        own: null,
        byMeaning: isByMeaning,
        meantFor: direction !== null && chooser.meant()(release) ? direction : null,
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

    const put = (pick: Pick, isForMood = false) =>
      adding.withPermit(
        Effect.gen(function* () {
          if (placed >= goal) return false;
          const [albumKey] = yield* stock([pick], planned);
          if (albumKey === undefined) return false;
          placed += 1;
          tally.placed.push(albumKey);
          if (pick.origin.byMeaning || pick.origin.meantFor !== null) tally.byMeaning.add(albumKey);
          if (isForMood || pick.origin.meantFor !== null) forMood.placed += 1;
          if (placed >= goal) yield* enough.open;
          return true;
        }).pipe(Effect.uninterruptible),
      );

    const accept = Effect.fnUntraced(function* (release: Release, candidate: Candidate) {
      if (known.has(release)) return true;
      const pick = toPick(release, candidate);
      if (candidate.path.isDirection === true && !answersPath(release, pick.origin)) return false;
      known.add(release);
      if (isComplete(release)) yield* put(pick, isMeant(candidate));
      else if (release.coverUrl !== null) silent.push({ release, candidate });
      return true;
    });
    /** Looks again at what was turned away, now that more is known about it. */
    const reconsider = Effect.suspend(() =>
      Effect.forEach(
        doubtful.splice(0),
        ({ candidate, release }) =>
          Effect.map(accept(release, candidate), (isIn) => {
            if (!isIn) doubtful.push({ candidate, release });
          }),
        { discard: true },
      ),
    );

    const consider = Effect.fnUntraced(function* (candidate: Candidate) {
      const { path } = candidate;
      const result = yield* catalog.lookUp(candidate.release.source.releaseId).pipe(Effect.result);
      if (Result.isFailure(result)) {
        // A release that is gone is skipped. A catalog that is down ends the dig.
        if (result.failure._tag === "UpstreamUnavailable") {
          tally.problem = result.failure;
          tally.hasStopped = true;
          yield* enough.open;
        }
        return;
      }
      const release = result.success;
      // The full record can name a master that the search result did not have.
      if (known.has(release) || judgement.isUnwanted(release)) return;
      if (!isVinylAlbum(release) || !isAsSearched(release, path)) return;
      if (isBackAtTheLeader(release, path, listener)) return;
      if (!(yield* accept(release, candidate))) doubtful.push({ release, candidate });
    });

    const isDone = () => placed >= goal || tally.hasStopped;
    const worker = Effect.gen(function* () {
      while (!isDone() && started < lookups) {
        const candidate = nextCandidate();
        if (candidate === undefined) {
          if (searches === 0 && underway === 0) break;
          news.closeUnsafe();
          yield* news.await;
          continue;
        }
        started += 1;
        underway += 1;
        if (isMeant(candidate)) {
          forMood.started += 1;
          forMood.underway += 1;
        }
        tally.lookups += 1;
        yield* report;
        yield* consider(candidate).pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              underway -= 1;
              if (isMeant(candidate)) forMood.underway -= 1;
              return news.open;
            }),
          ),
        );
        yield* report;
      }
      // The others may be waiting for something that will not come.
      yield* news.open;
    });

    yield* report;
    // Whoever is done first ends it: the workers with enough, or the searches with a defect.
    yield* Effect.raceFirst(
      Effect.all(Array.replicate(worker, AT_ONCE), { concurrency: AT_ONCE, discard: true }).pipe(
        Effect.raceFirst(enough.await),
      ),
      Effect.forEach(paths, search, { concurrency: AT_ONCE, discard: true }).pipe(
        Effect.andThen(Effect.never),
        Effect.raceFirst(loseThePatience),
      ),
    );
    // Said only now how they were found, because a slower search may have found them too.
    for (const { candidate, release } of silent.slice(0, Math.max(0, MOST_SILENT - tally.silent))) {
      if (yield* put(toPick(release, candidate), isMeant(candidate))) tally.silent += 1;
    }
    // With enough, it does not matter what the other searches would have found.
    return isWhole && !tally.hasStopped && (searches === 0 || placed >= goal);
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
    const { force, isDue, isForLike, isLiked, listener, overtakenBy, planned } = yield* change.withPermit(
      Effect.gen(function* () {
        // This looks at everything up to now, so it answers every wake-up up to now.
        yield* Queue.clear(wakeUps);
        yield* Ref.set(isNews, false);
        const listener = yield* listeners.listener;
        const isAsked = yield* Ref.getAndSet(asked, false);
        if (isForced || isAsked) yield* Ref.set(isUrgent, true);
        const isDue = isForced || isAsked || (yield* Ref.get(owed));
        const isLiked = yield* isLikeUnanswered(listener);
        const force = isDue || isLiked;
        // Asked again each time: what made the last attempt urgent may be undone by now.
        const isDemanded = (yield* Ref.get(isUrgent)) || (yield* Ref.get(callers)) > 0;
        const isAwaited = isDemanded || (yield* isLookedForward(listener));
        yield* isDemanded ? errand.asked.open : errand.asked.close;
        yield* isAwaited ? errand.awaited.open : errand.awaited.close;
        // Kept until a dig has ended, so one that is cut short is not forgotten.
        if (force) yield* Ref.set(owed, true);
        return {
          force,
          isDue,
          isLiked,
          /** Nobody asked for more. The crate is full, and only lacks something that follows from the like. */
          isForLike: isLiked && !isDue && countFresh(listener) >= FULL,
          listener,
          overtakenBy: yield* Ref.get(overtaken),
          planned: yield* Ref.get(taste),
        };
      }),
    );
    const waiting = countStaying(listener);
    const isShort = yield* isShortOfAnswers(listener);
    if (!force && waiting >= LOW && !isShort) {
      yield* Ref.set(pause, null);
      return null;
    }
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
    yield* Ref.set(progress, { looked: 0, checked: 0, added: 0, isAnswering: force || isShort });
    const seeking = isSeeking(listener);
    const like = unansweredLike(listener);
    const known = yield* Ref.get(followed);
    /** The threads that were followed since, and that no search has been able to look for yet. */
    const owedThreads = new Set(followedBy(listener).filter((id) => !known.includes(id)));
    const paths = planDig(listener, judgementOf(listener), owedThreads);

    /** Follows some paths. What an earlier part of this dig added is in the crate by now. */
    const follow = Effect.fnUntraced(function* (
      paths: ReadonlyArray<SearchPath>,
      goalFor: (now: Listener) => number,
      lookups: number,
    ) {
      const { waiting } = yield* listeners.listener;
      const now = { ...listener, waiting };
      return yield* gather(
        {
          paths,
          listener: now,
          goal: goalFor(now),
          lookups: Math.min(lookups, MOST_LOOKUPS - tally.lookups),
          planned,
          isAnswering: paths.some(({ lane }) => lane === "asked"),
        },
        tally,
      );
    });

    /** The direction got no answer because a catalog did not work, so it is still owed one. */
    let isUnanswered = false;
    const newPaths = paths.filter(
      ({ isDirection, lane, thread }) =>
        lane === "asked" && isDirection !== true && thread !== undefined && owedThreads.has(thread.id),
    );
    /** Looks for each of those by itself, newest first, so no other one takes its places. */
    const lookForNew = (goal: number) =>
      Effect.forEach(
        newPaths,
        Effect.fnUntraced(function* (path) {
          const isFull = isThreadFull(path, yield* listeners.listener);
          const isWhole = isFull || (yield* follow([path], () => goal, goal * LOOKUPS_EACH));
          if (isWhole || isThreadFull(path, yield* listeners.listener))
            owedThreads.delete(path.thread?.id ?? "");
        }),
        { discard: true },
      );
    /** With a direction, all that was asked for comes first and the rest gets what is left over. */
    const seek = Effect.gen(function* () {
      const before = yield* listeners.listener;
      const text = listener.direction?.text ?? null;
      /** A thread that the listener just followed is as urgent as the direction. */
      const followNew = lookForNew(FOLLOWED);
      // When the direction has answers or cannot get any, the thread is what they wait for.
      const isFollowFirst = countAnswers(before) >= LOW_ANSWERS || (yield* Ref.get(wasDry)) === text;
      if (isFollowFirst) yield* followNew;
      const placedBefore = tally.placed.length;
      const isWhole = yield* follow(
        paths.filter(({ isDirection }) => isDirection === true),
        // A like asks for something close to it, and not for more of the direction.
        (now) =>
          isForLike && countAnswers(now) >= LOW_ANSWERS
            ? 0
            : Math.max(ANSWERS - countAnswers(now), isDue ? FEW : 0),
        Math.ceil(MOST_LOOKUPS * ASKED_SHARE),
      );
      const now = yield* listeners.listener;
      const isShort = countAnswers(now) < LOW_ANSWERS;
      isUnanswered = isShort && !isWhole;
      if (isWhole) {
        const isEmpty = isShort && tally.placed.length === placedBefore;
        yield* Ref.set(dry, isEmpty ? text : null);
        yield* Ref.set(wasDry, isEmpty ? text : null);
      }
      if (!isFollowFirst) yield* followNew;
      const thin = paths.filter(
        (path) =>
          path.lane === "asked" &&
          path.isDirection !== true &&
          !newPaths.includes(path) &&
          !isThreadFull(path, now),
      );
      const rest = paths.filter(({ lane }) => lane !== "asked");
      yield* follow(thin, () => thin.length * FOLLOWED, thin.length * FOLLOWED * 2).pipe(
        Effect.andThen(
          follow(rest, (now) => Math.max(FULL - countStaying(now), isLiked ? FEW : 0), MOST_LOOKUPS),
        ),
        Effect.provideService(InBackground, errand),
      );
    });

    /** Without one, threads and likes share a dig. What was asked for is there before the rest is even searched. */
    const wander = Effect.gen(function* () {
      const goal = Math.max(FULL - countStaying(listener), force ? FRESH : 0);
      const before = tally.placed.length;
      const asked = paths.filter(({ lane }) => lane === "asked");
      if (!isForLike) {
        const share = Math.ceil(goal * ASKED_SHARE);
        const older = asked.filter((path) => !newPaths.includes(path));
        if (older.length < asked.length)
          yield* lookForNew(older.length === 0 ? share : Math.max(FOLLOWED, Math.ceil(share / asked.length)));
        yield* follow(
          older,
          () => share - (tally.placed.length - before),
          Math.ceil(MOST_LOOKUPS * ASKED_SHARE) - tally.lookups,
        );
      }
      yield* follow(
        paths.filter(({ lane }) => lane !== "asked"),
        () => (isForLike ? FEW : goal - (tally.placed.length - before)),
        MOST_LOOKUPS,
      ).pipe(Effect.provideService(InBackground, errand));
    });
    const work = seeking ? seek : wander;
    yield* Effect.raceFirst(work, Deferred.await(overtakenBy));
    const { byMeaning, placed } = tally;
    const problem = tally.problem === null ? null : sentence(tally.problem);
    // One step, so a change of taste comes either before all of this or after it.
    return yield* change.withPermit(
      Effect.gen(function* () {
        const isOutdated = (yield* Ref.get(taste)) !== planned;
        // A failing catalog is not asked again at once, whatever changed.
        if (isOutdated && problem === null) return "outdated" as const;
        yield* arrange("read", true);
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
        if (like !== undefined) yield* Ref.set(answered, like);
        if (!isOutdated)
          yield* Ref.set(
            followed,
            followedBy(listener).filter((id) => !owedThreads.has(id)),
          );
        const failed =
          tally.hasStopped ||
          isUnanswered ||
          owedThreads.size > 0 ||
          (report.added === 0 && problem !== null);
        // Nothing new came in for the direction, or nothing better than what waits, and enough does.
        // Asking again changes neither, unless the listener asked for just that.
        const isSettled =
          (seeking || placed.length > 0) &&
          !failed &&
          !isOutdated &&
          !(yield* Ref.get(isUrgent)) &&
          countStaying(yield* listeners.listener) >= LOW;
        if (failed || (report.added === 0 && !isSettled)) yield* rest(failed);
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
        // What it did was for the taste before this one, and says nothing about the next try.
        yield* Ref.set(progress, null);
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
      Ref.set(isUrgent, false).pipe(
        Effect.andThen(Ref.set(digging, false)),
        Effect.andThen(Ref.set(progress, null)),
        Effect.andThen(errand.asked.close),
        Effect.andThen(errand.awaited.close),
      ),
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
        progress: yield* Ref.get(progress),
        nextTryAt: (yield* Ref.get(pause))?.until ?? null,
      };
    }),
    topUp: wake,
    // Not interruptible: a caller who leaves must not leave a saved change without its sorting.
    follow: (vote) =>
      change.withPermit(
        Effect.gen(function* () {
          const directionNow = Effect.option(
            Effect.map(listeners.listener, ({ direction }) => direction?.text),
          );
          const before = yield* directionNow;
          const result = yield* vote;
          const after = yield* directionNow;
          // The last record of a direction ends it, and so does what is under way for it.
          const hasEnded = Option.isSome(before) && Option.isSome(after) && before.value !== after.value;
          if (hasEnded) yield* turnAway;
          // The vote is saved by now. A crate that could not be sorted is no reason to call it lost.
          yield* arrange("unread", hasEnded).pipe(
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
    start: Ref.set(asked, true).pipe(Effect.andThen(demand), Effect.andThen(wake)),
    retune: (work, dig, front) =>
      change.withPermit(
        Effect.gen(function* () {
          yield* turnAway;
          const result = yield* work;
          if (dig === "always") {
            yield* Ref.set(owed, true);
            // Finding nothing under the old taste says nothing about the new one.
            yield* Ref.update(pause, (current) => (current?.failed === true ? current : null));
            yield* Ref.update(streak, (last) => (last.failed ? last : { failed: false, length: 0 }));
            yield* Ref.set(dry, null);
            yield* Ref.set(progress, null);
          }
          yield* arrange(front).pipe(Effect.ensuring(wake));
          return result;
        }).pipe(Effect.uninterruptible),
      ),
    dig: Effect.fn("Digger.dig")((force: boolean) =>
      Effect.acquireUseRelease(
        Ref.update(callers, (count) => count + 1),
        () => Effect.andThen(demand, turn.withPermit(digInTurn(force))),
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
                meantFor: null,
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

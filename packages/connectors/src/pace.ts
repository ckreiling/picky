import { InBackground } from "@picky/core";
import type { Turns } from "./call.ts";
import { Clock, Duration, Effect, Latch, Semaphore } from "effect";

/** How many starts to keep free for work that matters more. */
export interface Reserve {
  /** What someone looks forward to, such as a dig after a like, leaves these for what they ask for next. */
  readonly awaited: number;
  /** What nobody waits for leaves these. */
  readonly quiet: number;
}

/** Requests past the limit, to find out whether others still use the account. */
export interface Probes {
  /** How many in any stretch of time. The limit and these together have to stay below the real one. */
  readonly most: number;
  /** How long the last answer has to be ago. */
  readonly every: Duration.Input;
}

/**
 * Lets at most `limit` effects start in any stretch of time this long. The
 * others wait for their turn instead of being refused. What the listener just
 * asked for may use all of them. Everything else leaves some free, so a request
 * does not queue behind a big dig. Work that was next for a whole stretch joins
 * the queue of the requests, or steady ones would hold it up for good.
 *
 * The other side may count more than this does: another copy of Picky on the
 * same account, or this one before a restart. `learn` takes what it counted,
 * and leaves room for the difference. Nobody says when those requests were, so
 * they count until a newer answer has a lower number, or for a whole stretch.
 * What was just asked for does not sit that out: it sends a probe now and then.
 */
export const makePace = Effect.fnUntraced(function* (
  limit: number,
  window: Duration.Input,
  reserve: Reserve,
  probes: Probes,
) {
  const span = Duration.toMillis(window);
  const probeEvery = Duration.toMillis(probes.every);
  let started: ReadonlyArray<number> = [];
  /** Starts that someone else made, as of the newest request with an answer. */
  let others = { count: 0, asOf: -Infinity };
  /** When each request started that has an answer, so the other side has surely counted it. */
  let counted: ReadonlyArray<number> = [];
  /** The answers that may be about the newest moment. Requests under way together can arrive in any order. */
  let latest: ReadonlyArray<{ readonly at: number; readonly used: number }> = [];
  /** How many of what the listener just asked for are in the queue. Only they are worth a probe. */
  let asking = 0;
  let probed: ReadonlyArray<number> = [];
  /** Lets those who wait look again, because the other side counted something else. */
  const news = yield* Latch.make(false);
  /** When the next probe may go. */
  const probeAt = (now: number) => {
    probed = probed.filter((at) => at > now - span);
    const [oldest = -Infinity] = probed;
    return probed.length < probes.most
      ? Math.max(others.asOf, probed.at(-1) ?? -Infinity) + probeEvery
      : oldest + span;
  };
  /** Starts at the first moment when fewer than `most` did lately. Says whether that was before `end`. */
  const start = (most: number, end = Infinity): Effect.Effect<boolean> =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => {
      if (now >= end) return Effect.succeed(false);
      const passes = others.asOf + span - now;
      const elsewhere = passes > 0 ? others.count : 0;
      const room = most - elsewhere;
      const oldest = room > 0 ? started.at(-room) : now;
      const own = oldest === undefined ? 0 : oldest + span - now;
      const wait = elsewhere > 0 ? Math.min(own, passes) : own;
      const ours = started.filter((at) => at > now - span).length;
      // Only the others are in the way, and what they left is enough for one more, or it would be refused.
      const isUseful = asking > 0 && most === limit && ours < most && ours + elsewhere < limit + probes.most;
      const probeIn = isUseful ? probeAt(now) - now : Infinity;
      if (wait <= 0 || probeIn <= 0) {
        if (wait > 0) probed = [...probed, now];
        started = [...started, now].slice(-(limit + probes.most));
        return Effect.succeed(true);
      }
      return Effect.sleep(Duration.millis(Math.min(wait, probeIn, end - now))).pipe(
        Effect.raceFirst(news.await),
        Effect.andThen(start(most, end)),
      );
    });
  // Each kind of work keeps its own order, and none holds up another's queue.
  const front = yield* Semaphore.make(1);
  const inFront = Effect.asVoid(front.withPermit(start(limit)));
  const atOnce = Effect.acquireUseRelease(
    Effect.suspend(() => {
      asking += 1;
      return news.release;
    }),
    () => inFront,
    () =>
      Effect.sync(() => {
        asking -= 1;
      }),
  );
  const leaving = (kept: number) =>
    Effect.map(Semaphore.make(1), (queue) =>
      queue.withPermit(
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) => start(limit - kept, now + span)),
          Effect.flatMap((hasStarted) => (hasStarted ? Effect.void : inFront)),
        ),
      ),
    );
  const soon = yield* leaving(reserve.awaited);
  const whenQuiet = yield* leaving(reserve.quiet);
  const next = Effect.flatMap(InBackground, (errand) => {
    if (errand === null || errand.asked.isOpen()) return atOnce;
    // It may start to matter more while it is in a queue.
    const onceAsked = Effect.andThen(errand.asked.await, atOnce);
    const whenAwaited = Effect.raceFirst(soon, onceAsked);
    return errand.awaited.isOpen()
      ? whenAwaited
      : Effect.raceFirst(whenQuiet, Effect.andThen(errand.awaited.await, whenAwaited)).pipe(
          Effect.raceFirst(onceAsked),
        );
  });
  const turns: Turns = {
    inTurn: (self) => Effect.andThen(next, self),
    learn: (used, sentAt) =>
      Effect.flatMap(Clock.currentTimeMillis, (now) => {
        counted = [...counted, sentAt].filter((at) => at > now - span);
        // What was answered before this one was sent is older for sure. Of the others, the highest
        // number is the safe one: whichever came last had all of these requests before it.
        latest = [...latest.filter(({ at }) => at >= sentAt), { at: now, used }];
        const most = Math.max(...latest.map((answer) => answer.used));
        others = { count: Math.max(0, most - counted.length), asOf: now };
        return Effect.asVoid(news.release);
      }),
  };
  return turns;
});

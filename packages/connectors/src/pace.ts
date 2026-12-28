import { InBackground } from "@picky/core";
import type { Turns } from "./call.ts";
import { Clock, Duration, Effect, Semaphore } from "effect";

/** How many starts to keep free for work that matters more. */
export interface Reserve {
  /** What someone looks forward to, such as a dig after a like, leaves these for what they ask for next. */
  readonly awaited: number;
  /** What nobody waits for leaves these. */
  readonly quiet: number;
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
 * and leaves room for the difference until that has passed.
 */
export const makePace = Effect.fnUntraced(function* (
  limit: number,
  window: Duration.Input,
  reserve: Reserve,
) {
  const span = Duration.toMillis(window);
  let started: ReadonlyArray<number> = [];
  /** Starts that someone else made, and when that was known. They pass evenly, because nobody says when each was. */
  let others = { count: 0, at: 0 };
  const othersAt = (now: number) => Math.ceil(others.count * Math.max(0, 1 - (now - others.at) / span));
  /** Starts at the first moment when fewer than `most` did lately. Says whether that was before `end`. */
  const start = (most: number, end = Infinity): Effect.Effect<boolean> =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => {
      if (now >= end) return Effect.succeed(false);
      const elsewhere = othersAt(now);
      const room = most - elsewhere;
      const oldest = room > 0 ? started.at(-room) : now;
      const own = oldest === undefined ? 0 : oldest + span - now;
      const wait = elsewhere > 0 ? Math.min(own, span / others.count) : own;
      if (wait <= 0) {
        started = [...started, now].slice(-limit);
        return Effect.succeed(true);
      }
      return Effect.andThen(Effect.sleep(Duration.millis(Math.min(wait, end - now))), start(most, end));
    });
  // Each kind of work keeps its own order, and none holds up another's queue.
  const front = yield* Semaphore.make(1);
  const atOnce = Effect.asVoid(front.withPermit(start(limit)));
  const leaving = (kept: number) =>
    Effect.map(Semaphore.make(1), (queue) =>
      queue.withPermit(
        Clock.currentTimeMillis.pipe(
          Effect.flatMap((now) => start(limit - kept, now + span)),
          Effect.flatMap((hasStarted) => (hasStarted ? Effect.void : atOnce)),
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
    learn: (used) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const own = started.filter((at) => at > now - span).length;
        others = { count: Math.max(0, used - own), at: now };
      }),
  };
  return turns;
});

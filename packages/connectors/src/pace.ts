import { InBackground } from "@picky/core";
import { Clock, Duration, Effect, Semaphore } from "effect";

/**
 * Lets at most `limit` effects start in any stretch of time this long. The
 * others wait for their turn instead of being refused. Work in the background
 * leaves `reserve` of them free, so what someone waits for does not queue
 * behind it. Once it was next for a whole stretch, it joins the queue of the
 * others, or steady requests would hold it up for good.
 */
export const makePace = Effect.fnUntraced(function* (limit: number, window: Duration.Input, reserve: number) {
  const span = Duration.toMillis(window);
  let started: ReadonlyArray<number> = [];
  /** Starts at the first moment when fewer than `most` did lately. Says whether that was before `end`. */
  const start = (most: number, end = Infinity): Effect.Effect<boolean> =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => {
      if (now >= end) return Effect.succeed(false);
      const oldest = started.at(-most);
      const wait = oldest === undefined ? 0 : oldest + span - now;
      if (wait <= 0) {
        started = [...started, now].slice(-limit);
        return Effect.succeed(true);
      }
      return Effect.andThen(Effect.sleep(Duration.millis(Math.min(wait, end - now))), start(most, end));
    });
  // Each kind of work keeps its own order, and neither holds up the other's queue.
  const front = yield* Semaphore.make(1);
  const back = yield* Semaphore.make(1);
  const atOnce = front.withPermit(start(limit));
  const whenQuiet = back.withPermit(
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) => start(limit - reserve, now + span)),
      Effect.flatMap((hasStarted) => (hasStarted ? Effect.void : atOnce)),
    ),
  );
  const next = Effect.flatMap(InBackground, (wanted) =>
    wanted === null || wanted.isOpen()
      ? atOnce
      : // Someone may start to wait for it while it is in the queue.
        Effect.raceFirst(whenQuiet, Effect.andThen(wanted.await, atOnce)),
  );
  return <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.andThen(next, self);
});

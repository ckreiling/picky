import { InBackground } from "@picky/core";
import { Clock, Duration, Effect, Semaphore } from "effect";

/**
 * Lets at most `limit` effects start in any stretch of time this long. The
 * others wait for their turn instead of being refused. Work in the background
 * leaves `reserve` of them free, so what someone waits for does not queue
 * behind it. It stops doing so once it was next for a whole stretch, or a
 * steady trickle of requests would hold it up for good.
 */
export const makePace = Effect.fnUntraced(function* (limit: number, window: Duration.Input, reserve: number) {
  const span = Duration.toMillis(window);
  let started: ReadonlyArray<number> = [];
  /** Starts at the first moment there is room. Until `polite`, only when that leaves the reserve free. */
  const start = (polite: number): Effect.Effect<void> =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => {
      const isPolite = now < polite;
      const oldest = started.at(isPolite ? reserve - limit : -limit);
      const wait = oldest === undefined ? 0 : oldest + span - now;
      if (wait <= 0) {
        started = [...started, now].slice(-limit);
        return Effect.void;
      }
      const pause = isPolite ? Math.min(wait, polite - now) : wait;
      return Effect.andThen(Effect.sleep(Duration.millis(pause)), start(polite));
    });
  // Each kind of work keeps its own order, and neither holds up the other's queue.
  const front = yield* Semaphore.make(1);
  const back = yield* Semaphore.make(1);
  const atOnce = front.withPermit(start(0));
  const whenQuiet = back.withPermit(Effect.flatMap(Clock.currentTimeMillis, (now) => start(now + span)));
  const next = Effect.flatMap(InBackground, (wanted) =>
    wanted === null || wanted.isOpen()
      ? atOnce
      : // Someone may start to wait for it while it is in the queue.
        Effect.raceFirst(whenQuiet, Effect.andThen(wanted.await, atOnce)),
  );
  return <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.andThen(next, self);
});

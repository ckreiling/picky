import { InBackground } from "@picky/core";
import { Clock, Duration, Effect, Semaphore } from "effect";

/**
 * Lets at most `limit` effects start in any stretch of time this long. The
 * others wait for their turn instead of being refused. Work in the background
 * leaves `reserve` of them free, so what someone waits for does not queue
 * behind it.
 */
export const makePace = Effect.fnUntraced(function* (limit: number, window: Duration.Input, reserve: number) {
  const span = Duration.toMillis(window);
  const turn = yield* Semaphore.make(1);
  let started: ReadonlyArray<number> = [];
  /** Starts if fewer than `most` did lately, and returns how long to wait otherwise. */
  const tryStart = (most: number) =>
    Effect.map(Clock.currentTimeMillis, (now) => {
      const oldest = started.at(-most);
      const wait = oldest === undefined ? 0 : oldest + span - now;
      if (wait > 0) return wait;
      started = [...started, now].slice(-limit);
      return 0;
    });
  const start = (most: number): Effect.Effect<void> =>
    tryStart(most).pipe(
      Effect.flatMap((wait) =>
        wait === 0 ? Effect.void : Effect.andThen(Effect.sleep(Duration.millis(wait)), start(most)),
      ),
    );
  // Each kind of work keeps its own order, and neither holds up the other's queue.
  const inBackground = yield* Semaphore.make(1);
  const next = Effect.flatMap(InBackground, (isBackground) =>
    isBackground ? inBackground.withPermit(start(limit - reserve)) : turn.withPermit(start(limit)),
  );
  return <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.andThen(next, self);
});

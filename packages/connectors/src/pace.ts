import { Clock, Duration, Effect, Semaphore } from "effect";

/**
 * Lets at most `limit` effects start in any stretch of time this long. The
 * others wait for their turn, in order, instead of being refused.
 */
export const makePace = Effect.fnUntraced(function* (limit: number, window: Duration.Input) {
  const span = Duration.toMillis(window);
  const turn = yield* Semaphore.make(1);
  let started: ReadonlyArray<number> = [];
  const start = turn.withPermit(
    Effect.gen(function* () {
      const [oldest] = started.slice(-limit);
      if (started.length >= limit && oldest !== undefined) {
        yield* Effect.sleep(Duration.millis(Math.max(0, oldest + span - (yield* Clock.currentTimeMillis))));
      }
      started = [...started, yield* Clock.currentTimeMillis].slice(-limit);
    }),
  );
  return <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.andThen(start, self);
});

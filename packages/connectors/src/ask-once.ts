import { type Errand, InBackground } from "@picky/core";
import { Cache, type Duration, Effect, Exit, Latch } from "effect";

/** An answer that is on its way. It matters as much as it does to the caller who needs it most. */
interface Underway {
  readonly errand: Errand;
  callers: number;
}

/** Opens a latch once another one is. It only ends by being interrupted. */
const pass = (from: Latch.Latch, to: Latch.Latch) =>
  from.await.pipe(Effect.andThen(to.open), Effect.andThen(Effect.never));

/**
 * Keeps good answers for some time, and asks the same thing once however many
 * want to know. Whoever asks first does not decide how urgent it is: as soon as
 * one of them waits for the answer, it is no longer work in the background.
 */
export const askOnce = Effect.fnUntraced(function* <Key, A, E>(
  ask: (key: Key) => Effect.Effect<A, E>,
  options: { readonly capacity: number; readonly keep: Duration.Input },
) {
  const answers = yield* Cache.makeWith(ask, {
    capacity: options.capacity,
    // A failure is asked again the next time.
    timeToLive: (exit) => (Exit.isSuccess(exit) ? options.keep : 0),
  });
  const underway = new Map<Key, Underway>();
  const join = (key: Key) =>
    Effect.sync(() => {
      const entry = underway.get(key) ?? {
        errand: { awaited: Latch.makeUnsafe(false), asked: Latch.makeUnsafe(false) },
        callers: 0,
      };
      entry.callers += 1;
      underway.set(key, entry);
      return entry;
    });
  const leave = (key: Key, entry: Underway) =>
    Effect.sync(() => {
      entry.callers -= 1;
      if (entry.callers === 0) underway.delete(key);
    });
  return (key: Key): Effect.Effect<A, E> =>
    Effect.acquireUseRelease(
      join(key),
      ({ errand }) =>
        Effect.flatMap(InBackground, (mine) => {
          const answer = Cache.get(answers, key).pipe(Effect.provideService(InBackground, errand));
          if (mine === null) return Effect.andThen(errand.asked.open, answer);
          // At once, or it would start out in the queue of what nobody waits for.
          if (mine.awaited.isOpen()) errand.awaited.openUnsafe();
          if (mine.asked.isOpen()) errand.asked.openUnsafe();
          return Effect.raceFirst(
            answer,
            Effect.all([pass(mine.awaited, errand.awaited), pass(mine.asked, errand.asked)], {
              concurrency: 2,
              discard: true,
            }).pipe(Effect.andThen(Effect.never)),
          );
        }),
      (entry) => leave(key, entry),
    );
});

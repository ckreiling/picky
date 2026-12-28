import { InBackground } from "@picky/core";
import { Cache, type Duration, Effect, Exit, Latch } from "effect";

/** An answer that is on its way. */
interface Underway {
  /** Opens when someone waits for it, also if it was asked for in the background. */
  readonly wanted: Latch.Latch;
  callers: number;
}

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
      const entry = underway.get(key) ?? { wanted: Latch.makeUnsafe(false), callers: 0 };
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
      ({ wanted }) =>
        Effect.flatMap(InBackground, (mine) => {
          const answer = Cache.get(answers, key).pipe(Effect.provideService(InBackground, wanted));
          return mine === null || mine.isOpen()
            ? Effect.andThen(wanted.open, answer)
            : Effect.raceFirst(
                answer,
                mine.await.pipe(Effect.andThen(wanted.open), Effect.andThen(Effect.never)),
              );
        }),
      (entry) => leave(key, entry),
    );
});

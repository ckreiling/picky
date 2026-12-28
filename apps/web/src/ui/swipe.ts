import { Mount } from "effect/ui";
import { Swipe } from "effect/ui/kit";
import { Effect, Stream } from "effect";

const MOVEMENT = "--swipe-movement-x";
const DRAG = "--drag";

/** Mirrors the movement in px as a plain number, because CSS cannot turn px into an angle or an opacity. */
const mirrorMovement = (node: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const observer = new MutationObserver(() => {
        const drag = `${Number.parseFloat(node.style.getPropertyValue(MOVEMENT)) || 0}`;
        // Writing the style wakes the observer again, so only write a change.
        if (node.style.getPropertyValue(DRAG) !== drag) node.style.setProperty(DRAG, drag);
      });
      observer.observe(node, { attributeFilter: ["style"] });
      return observer;
    }),
    (observer) => Effect.sync(() => observer.disconnect()),
  );

/** Lets a sleeve be thrown to either side. It tilts and shows its stamp as it goes. */
export const SwipeSleeve = Mount.makeStream(
  "SwipeSleeve",
  { args: Swipe.TrackSwipeArgs },
  (node: HTMLElement, args, changes) =>
    Stream.unwrap(mirrorMovement(node).pipe(Effect.as(Swipe.trackSwipe(node, args, changes)))),
);

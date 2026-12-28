import { Direction, type steerDig, Stance, ThreadRef } from "@picky/contracts";
import { Schema } from "effect";

/** How a request was before the listener changed it, so that one press puts it back. */
export const Before = Schema.Union([
  Schema.TaggedStruct("Direction", { direction: Schema.NullOr(Direction) }),
  Schema.TaggedStruct("Thread", { thread: ThreadRef, stance: Stance }),
]);
export type Before = typeof Before.Type;

/** What to send to set a direction, or to put an earlier one back with the votes it had left. */
export const steeringTo = (direction: Direction | null): typeof steerDig.input.Type =>
  direction === null
    ? { text: null, scope: "crate" }
    : {
        text: direction.text,
        scope: direction.scope,
        ...(direction.votesLeft !== null && { votesLeft: direction.votesLeft }),
      };

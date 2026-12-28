import { Direction, type setThread, type steerDig, Stance, ThreadRef } from "@picky/contracts";
import { Schema } from "effect";

/** How a request was before the listener changed it, so that one press puts it back. */
export const Before = Schema.Union([
  Schema.TaggedStruct("Direction", { direction: Schema.NullOr(Direction) }),
  Schema.TaggedStruct("Thread", { thread: ThreadRef, stance: Stance }),
]);
export type Before = typeof Before.Type;

/**
 * What a change leaves to undo: what it replaced, or `null` after an undo. One
 * that changed nothing leaves what was there. The service says what it replaced,
 * because the page may not have seen the change before it.
 */
export const Undoable = Schema.NullOr(Schema.Union([Before, Schema.Literal("as it was")]));
export type Undoable = typeof Undoable.Type;

export const undoThread = ({ before, stance, thread }: typeof setThread.output.Type): Undoable =>
  before === stance ? "as it was" : { _tag: "Thread", thread, stance: before };

export const undoDirection = ({ before, direction }: typeof steerDig.output.Type): Undoable =>
  before === null && direction === null ? "as it was" : { _tag: "Direction", direction: before };

export const nextBefore = (last: Before | null, undoable: Undoable) =>
  undoable === "as it was" ? last : undoable;

/** What to send to set a direction, or to put an earlier one back with the votes it had left. */
export const steeringTo = (direction: Direction | null): typeof steerDig.input.Type =>
  direction === null
    ? { text: null, scope: "crate" }
    : {
        text: direction.text,
        scope: direction.scope,
        ...(direction.votesLeft !== null && { votesLeft: direction.votesLeft }),
      };

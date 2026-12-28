import { AlbumKey, Direction, type setThread, type steerDig, Stance, ThreadRef } from "@picky/contracts";
import { Schema } from "effect";
import { Command } from "effect/ui";

import { SetThread } from "../commands/set-thread.ts";
import { SteerDig } from "../commands/steer-dig.ts";
import { failureText } from "../services/api.ts";

/** How a request was before the listener changed it, so that one press puts it back. */
const Before = Schema.Union([
  Schema.TaggedStruct("Direction", {
    direction: Schema.NullOr(Direction),
    /** What took its place. Only that is taken back, and not what another page asked for since. */
    after: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("Thread", { thread: ThreadRef, stance: Stance }),
]);
type Before = typeof Before.Type;

/** What the listener asks for: another direction, or more or less of a thread. */
export type Change =
  | { readonly _tag: "Direction"; readonly to: typeof steerDig.input.Type }
  | { readonly _tag: "Thread"; readonly thread: ThreadRef; readonly stance: Stance };

/**
 * The changes of taste a page sends, with what it says about the last one. One
 * page owns all of them, also those from its dialog, so that a late answer
 * never takes the place of a newer one.
 */
export const Changes = Schema.Struct({
  /** Each change has a number. This is the last one sent. */
  sent: Schema.Int,
  /** How many of them were not answered yet. */
  open: Schema.Int,
  /** The newest one that changed something or was refused. */
  heard: Schema.Int,
  /** What just happened, and what Undo next to it goes back to. They only change together. */
  notice: Schema.String,
  before: Schema.NullOr(Before),
  /** The record that just made way for another one, without a vote. The way back to it is next to the notice. */
  left: Schema.NullOr(AlbumKey),
  /** Whether the dialog is open, and how often it was opened, so that each time it starts empty. */
  tuning: Schema.Boolean,
  opened: Schema.Int,
  /** The change that the open dialog waits for. */
  submitted: Schema.NullOr(Schema.Int),
  /** Why the dialog's change was refused. */
  refusal: Schema.NullOr(Schema.String),
});
export type Changes = typeof Changes.Type;

export const noChanges: Changes = {
  sent: 0,
  open: 0,
  heard: 0,
  notice: "",
  before: null,
  left: null,
  tuning: false,
  opened: 0,
  submitted: null,
  refusal: null,
};

/**
 * Something else happened. There is no undo next to it. `since` is the last
 * change sent when it began: a change made after that is newer and stays.
 */
export const said = (
  changes: Changes,
  notice: string,
  since = changes.sent,
  left: AlbumKey | null = null,
): Changes => (changes.sent > since ? changes : { ...changes, notice, before: null, left });

export const openTune = (changes: Changes): Changes => ({
  ...changes,
  tuning: true,
  opened: changes.opened + 1,
  submitted: null,
  refusal: null,
});

export const closeTune = (changes: Changes): Changes => ({
  ...changes,
  tuning: false,
  submitted: null,
  refusal: null,
});

export const send = (changes: Changes, from: "page" | "dialog" = "page"): Changes => {
  const sent = changes.sent + 1;
  return {
    ...changes,
    sent,
    open: changes.open + 1,
    ...(from === "dialog" && { submitted: sent, refusal: null }),
  };
};

/** A change that was made. `before` is `undefined` when everything already was like that. */
export const Changed = {
  at: Schema.Int,
  notice: Schema.String,
  before: Schema.UndefinedOr(Schema.NullOr(Before)),
};

export const answer = (
  changes: Changes,
  {
    at,
    before,
    notice,
  }: { readonly at: number; readonly notice: string; readonly before: Before | null | undefined },
): Changes => {
  const settled = { ...changes, open: changes.open - 1 };
  const next = at === changes.submitted ? closeTune(settled) : settled;
  if (at < next.heard) return next;
  // Nothing changed, so what the last change says still holds.
  if (before === undefined) return next.before === null ? { ...next, notice, left: null } : next;
  return { ...next, heard: at, notice, before, left: null };
};

export const Refused = { at: Schema.Int, reason: Schema.String };

/** The dialog says itself why its change was refused. The page says it for all others. */
export const refuse = (
  changes: Changes,
  { at, reason }: { readonly at: number; readonly reason: string },
): { readonly changes: Changes; readonly problem: string | null } => {
  const open = changes.open - 1;
  // Nobody knows what holds now, so what a change before it said, and its Undo, may not. A newer one still does.
  const settled =
    at < changes.heard
      ? { ...changes, open }
      : { ...changes, open, heard: at, notice: "", before: null, left: null };
  return at === changes.submitted
    ? { changes: { ...settled, submitted: null, refusal: reason }, problem: null }
    : { changes: settled, problem: reason };
};

const replacedStance = ({ before, stance, thread }: typeof setThread.output.Type): Before | undefined =>
  before === stance ? undefined : { _tag: "Thread", thread, stance: before };

const replacedDirection = ({ before, direction }: typeof steerDig.output.Type): Before | undefined =>
  before?.text === direction?.text &&
  before?.scope === direction?.scope &&
  before?.votesLeft === direction?.votesLeft
    ? undefined
    : { _tag: "Direction", direction: before, after: direction?.text ?? null };

/** As long as a call may take. The page then has the new crate, or knows that it could not get it. */
export const UNTIL_SHOWN = "15 seconds";

/**
 * The call to the service for the change that was sent last. It is answered
 * together with what it changed, so the page never says that it turned while
 * it still shows, and leads to, what was there before. The service says
 * what it replaced, because the page may not have seen the change before it.
 * Without a notice it is an undo, which leaves nothing to take back.
 */
export const callFor = <M, N>(
  { sent: at }: Changes,
  change: Change,
  notice: string | null,
  on: {
    readonly changed: (answer: {
      readonly at: number;
      readonly notice: string;
      readonly before: Before | null | undefined;
    }) => M;
    readonly refused: (refusal: { readonly at: number; readonly reason: string }) => N;
  },
) => {
  const changed = (before: Before | undefined) =>
    on.changed({
      at,
      notice: notice ?? "Back to how it was.",
      before: notice === null ? null : before,
    });
  const onFailure = (error: { readonly _tag: string; readonly message: string }) =>
    on.refused({ at, reason: failureText(error) });
  return change._tag === "Thread"
    ? SetThread.make({ thread: change.thread, stance: change.stance }).pipe(
        Command.match({ onSuccess: (done) => changed(replacedStance(done)), onFailure }),
        Command.afterRefetch(UNTIL_SHOWN),
      )
    : SteerDig.make(change.to).pipe(
        Command.match({ onSuccess: (done) => changed(replacedDirection(done)), onFailure }),
        Command.afterRefetch(UNTIL_SHOWN),
      );
};

/** Clears the direction the listener sees. When that is an old one by now, the service leaves the new one alone. */
export const clearing = (shown: string | null): Change => ({
  _tag: "Direction",
  to: { text: null, scope: "crate", replaces: shown },
});

/** What puts back what was there before, a direction with the votes it had left. */
export const undoOf = (before: Before): Change => {
  if (before._tag === "Thread") return before;
  const { after, direction } = before;
  return direction === null
    ? clearing(after)
    : {
        _tag: "Direction",
        to: {
          text: direction.text,
          scope: direction.scope,
          replaces: after,
          ...(direction.votesLeft !== null && { votesLeft: direction.votesLeft }),
        },
      };
};

import { AlbumKey } from "@picky/contracts";
import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";

import { clearHeight } from "./overlay.ts";

/** How much of something has to show before it can be recognised, in px at most. */
const ENOUGH = 130;

/** Whether enough of the sleeve or the player shows to see which record it is. */
const isInSight = (sleeve: Element) => {
  const { height, top } = sleeve.getBoundingClientRect();
  return top >= 0 && top + Math.min(height, ENOUGH) <= clearHeight();
};

/**
 * A new record can come up while the listener reads the last one's note. One
 * column starts at the top of the page again, with what was asked for and the
 * way back to the other matches. Only when that hides the sleeve, or in two
 * columns, does the record itself come to the top.
 */
const bringUp = (node: HTMLElement, hasMoved: boolean) =>
  Effect.sync(() => {
    const stage = node.closest(".stage") ?? node;
    const sleeve = stage.querySelector(".artboard");
    // A page that was just opened starts at its top.
    if (sleeve === null || (globalThis.scrollY === 0 && !hasMoved)) return;
    if (globalThis.matchMedia("(width <= 800px)").matches) globalThis.scrollTo({ top: 0 });
    if (!isInSight(sleeve)) stage.scrollIntoView({ block: "start" });
  });

/** Reports which record came into view, or `null` for an empty crate. A vote in another tab does it too. */
export const RecordShown = Mount.make(
  "RecordShown",
  { args: { albumKey: Schema.NullOr(AlbumKey), hasMoved: Schema.Boolean } },
  (node: HTMLElement, { albumKey, hasMoved }) => Effect.as(bringUp(node, hasMoved), { albumKey }),
);

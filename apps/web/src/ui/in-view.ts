import { Effect } from "effect";
import { Mount } from "effect/ui";

import { clearHeight } from "./overlay.ts";

/** What the player keeps free above and below it, roughly. */
const MARGINS = 80;

/**
 * Brings something into the window when it appears, no further than needed.
 * Listen can be pressed from anywhere on the page, and the player must not
 * open out of sight. In a window too low for all of it, its start is what counts.
 * The space to keep around it is a scroll margin in the CSS.
 */
export const InView = Mount.make("InView", { args: {} }, (node: HTMLElement) =>
  Effect.sync(() =>
    node.scrollIntoView({ block: node.offsetHeight > clearHeight() - MARGINS ? "start" : "nearest" }),
  ),
);

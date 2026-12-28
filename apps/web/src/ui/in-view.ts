import { Effect } from "effect";
import { Mount } from "effect/ui";

/**
 * Brings something into the window when it appears, no further than needed.
 * Listen can be pressed from anywhere on the page, and the player must not
 * open out of sight. The space to keep around it is a scroll margin in the CSS.
 */
export const InView = Mount.make("InView", { args: {} }, (node: HTMLElement) =>
  Effect.sync(() => node.scrollIntoView({ block: "nearest" })),
);

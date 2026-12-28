import { AlbumKey } from "@picky/contracts";
import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";

import { clearHeight } from "./overlay.ts";

/** Whether at least the first lines of the title can be read. */
const isInSight = (title: Element) => {
  const { height, top } = title.getBoundingClientRect();
  return top >= 0 && top + Math.min(height, 60) <= clearHeight();
};

/**
 * A new record can come up while the listener reads the last one's note. One
 * column starts at the top of the page again. When that does not show what the
 * record is, or there are two columns, the record itself comes to the top.
 */
const bringUp = (node: HTMLElement) =>
  Effect.sync(() => {
    const title = node.querySelector("h2");
    if (globalThis.scrollY === 0 || title === null) return;
    if (globalThis.matchMedia("(width <= 800px)").matches) globalThis.scrollTo({ top: 0 });
    if (!isInSight(title)) (node.closest(".stage") ?? node).scrollIntoView({ block: "start" });
  });

/** Reports which record came into view, or `null` for an empty crate. A vote in another tab does it too. */
export const RecordShown = Mount.make(
  "RecordShown",
  { args: { albumKey: Schema.NullOr(AlbumKey) } },
  (node: HTMLElement, { albumKey }) => Effect.as(bringUp(node), { albumKey }),
);

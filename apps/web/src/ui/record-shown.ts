import { AlbumKey } from "@picky/contracts";
import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";

/**
 * A new record can come up while the listener reads the last one's note. One
 * column starts at the top again. Two only scroll when the new title would be
 * out of sight.
 */
const bringUp = (node: HTMLElement) =>
  Effect.sync(() => {
    if (globalThis.scrollY === 0) return;
    if (globalThis.matchMedia("(width <= 800px)").matches) globalThis.scrollTo({ top: 0 });
    else if (node.getBoundingClientRect().top < 0) node.scrollIntoView({ block: "start" });
  });

/** Reports which record came into view, or `null` for an empty crate. A vote in another tab does it too. */
export const RecordShown = Mount.make(
  "RecordShown",
  { args: { albumKey: Schema.NullOr(AlbumKey) } },
  (node: HTMLElement, { albumKey }) => Effect.as(bringUp(node), { albumKey }),
);

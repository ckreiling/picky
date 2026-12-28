import { AlbumKey } from "@picky/contracts";
import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";

/** Where the page is one column, a new record can come up while the listener reads the last one's note. */
const backToTop = Effect.sync(() => {
  if (globalThis.scrollY > 0 && globalThis.matchMedia("(width <= 800px)").matches) {
    globalThis.scrollTo({ top: 0 });
  }
});

/** Reports which record came into view, or `null` for an empty crate. A vote in another tab does it too. */
export const RecordShown = Mount.make(
  "RecordShown",
  { args: { albumKey: Schema.NullOr(AlbumKey) } },
  (_, { albumKey }) => Effect.as(backToTop, { albumKey }),
);

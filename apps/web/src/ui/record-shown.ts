import { AlbumKey } from "@picky/contracts";
import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";

/** Reports which record came into view, or `null` for an empty crate. A vote in another tab does it too. */
export const RecordShown = Mount.make(
  "RecordShown",
  { args: { albumKey: Schema.NullOr(AlbumKey) } },
  (_, { albumKey }) => Effect.succeed({ albumKey }),
);

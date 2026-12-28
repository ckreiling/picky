import { AlbumKey } from "@picky/contracts";
import { Effect } from "effect";
import { Mount } from "effect/ui";

/** Reports that a record came into view, whether a vote or another tab brought it there. */
export const RecordShown = Mount.make("RecordShown", { args: { albumKey: AlbumKey } }, (_, { albumKey }) =>
  Effect.succeed({ albumKey }),
);

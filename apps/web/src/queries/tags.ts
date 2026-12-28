import { Query } from "effect/ui";

/** Everything a vote changes. Casting or undoing one refetches it all. */
export const CrateTag = Query.Tag("crate");

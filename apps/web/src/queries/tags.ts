import { Query } from "effect/ui";

/**
 * Everything that depends on what the listener did. A vote, a direction or a
 * thread changes the crate, the likes and the taste together, so each of them
 * refetches whatever is on screen.
 */
export const ListenerTag = Query.Tag("listener");

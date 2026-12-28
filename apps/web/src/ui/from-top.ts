import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";

/**
 * Starts a dialog at its top when it is about something else than the last
 * time. A browser keeps how far it was scrolled, which is right for the same
 * list: the listener goes on where they were.
 */
export const FromTop = Mount.make(
  "FromTop",
  { args: { text: Schema.String } },
  (node: HTMLElement, { text }) =>
    Effect.sync(() => {
      const dialog = node.closest("dialog");
      if (dialog === null || dialog.dataset["about"] === text) return;
      dialog.dataset["about"] = text;
      dialog.scrollTo({ top: 0 });
    }),
);

import { Effect } from "effect";
import { Mount } from "effect/ui";

const HEIGHT = "--dock";

/**
 * Tells the page how high the buttons at the bottom are, so that it keeps that
 * much free. It depends on the record, the window and the size of the text.
 */
export const DockHeight = Mount.make("DockHeight", { args: {} }, (node: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const { style } = node.ownerDocument.documentElement;
      const observer = new ResizeObserver(() => style.setProperty(HEIGHT, `${node.offsetHeight}px`));
      observer.observe(node);
      return { observer, style };
    }),
    ({ observer, style }) =>
      Effect.sync(() => {
        observer.disconnect();
        style.removeProperty(HEIGHT);
      }),
  ).pipe(Effect.asVoid),
);

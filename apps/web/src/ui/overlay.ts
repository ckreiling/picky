import { Effect } from "effect";
import { Mount } from "effect/ui";

const HEIGHT = "--overlay";

/** How much of the window is above what lies over its lower edge. */
export const clearHeight = () => {
  const { style } = globalThis.document.documentElement;
  return globalThis.innerHeight - (Number.parseFloat(style.getPropertyValue(HEIGHT)) || 0);
};

/**
 * Tells the page how high something is that lies over the lower edge of the
 * window, so that the page keeps that much free. It depends on the record, the
 * window and the size of the text. What has the focus stays in sight above it.
 */
export const Overlay = Mount.make("Overlay", { args: {} }, (node: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const { documentElement } = node.ownerDocument;
      const observer = new ResizeObserver(() => {
        documentElement.style.setProperty(HEIGHT, `${node.offsetHeight}px`);
        const { activeElement } = node.ownerDocument;
        if (activeElement === null || activeElement === node.ownerDocument.body) return;
        if (!node.contains(activeElement)) activeElement.scrollIntoView({ block: "nearest" });
      });
      observer.observe(node);
      return { documentElement, observer };
    }),
    ({ documentElement, observer }) =>
      Effect.sync(() => {
        observer.disconnect();
        documentElement.style.removeProperty(HEIGHT);
      }),
  ).pipe(Effect.asVoid),
);

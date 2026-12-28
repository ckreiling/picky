import { Effect } from "effect";
import { Mount } from "effect/ui";

/**
 * Takes an image that does not load out of sight, so what lies under it shows
 * without a torn icon on top. The listener goes with the image.
 */
export const SpareImage = Mount.make("SpareImage", { args: {} }, (image: HTMLImageElement) =>
  Effect.sync(() => {
    const hide = () => {
      image.hidden = true;
    };
    // It can have failed before anyone listened.
    if (image.complete && image.naturalWidth === 0) hide();
    image.addEventListener("error", hide, { once: true });
  }),
);

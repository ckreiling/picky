import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { icon } from "../ui/icon.ts";

/** A modal the browser runs: it holds the focus, and Escape asks to close it. */
export const modal = <M>(
  h: Html.H<M>,
  options: {
    readonly open: boolean;
    readonly label: string;
    readonly onClose: M;
    readonly children: View.Input<M>;
  },
) =>
  h.dialog
    .attr("aria-label", options.label)
    .modal(options.open)
    .on("cancel", options.onClose)
    .children(
      options.open && [
        h.button
          .key("close")
          .class("round close")
          .attrs({ type: "button", "aria-label": "Close" })
          .on("click", options.onClose)
          .children(icon(h, "close")),
        h.div.key("body").class("dialog-body").children(options.children),
      ],
    );

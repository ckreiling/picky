import type { Release } from "@picky/contracts";
import type { Html } from "effect/ui/html";

const COLOURS = 5;

/** A stable colour for a record, so its drawn sleeve always looks the same. */
const colourOf = (text: string) =>
  Array.from(text, (letter) => letter.codePointAt(0) ?? 0).reduce(
    (sum, code) => (sum * 31 + code) % 9973,
    7,
  ) % COLOURS;

/** The sleeve with its record behind it. Without a cover image the title is the art. */
export const sleeve = <M>(h: Html.H<M>, release: Release) =>
  h.div
    .class("artboard")
    .attr("aria-hidden", "true")
    .children(
      h.div.class("vinyl").children(h.div.class("vinyl-label").children("Picky")),
      release.coverUrl === null
        ? h.div
            .class(`cover cover-drawn cover-${colourOf(release.artist + release.title)}`)
            .children(
              h.span.class("cover-artist").children(release.artist),
              h.span.class("cover-title").children(release.title),
              h.span.class("cover-number").children(release.catalogNumber ?? ""),
            )
        : h.img.class("cover").attrs({ src: release.coverUrl, alt: "", referrerpolicy: "no-referrer" }),
    );

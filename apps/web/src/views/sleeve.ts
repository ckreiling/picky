import { type Release, spellingsOf } from "@picky/contracts";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import { sizeOf } from "../ui/names.ts";
import { SpareImage } from "../ui/spare-image.ts";

const COLOURS = 5;

/** A stable colour for a record, so its drawn sleeve always looks the same. */
const colourOf = (text: string) =>
  Array.from(text, (letter) => letter.codePointAt(0) ?? 0).reduce(
    (sum, code) => (sum * 31 + code) % 9973,
    7,
  ) % COLOURS;

/**
 * The front of a sleeve. A drawn one lies under the photo, so a record without
 * a photo, or with one that does not load, still has a cover.
 */
export const cover = <M>(h: Html.H<M>, release: Pick<Release, "artist" | "coverUrl" | "title">) => {
  const [title] = spellingsOf(release.title);
  const [artist] = spellingsOf(release.artist);
  return h.div
    .class("cover")
    .attr("aria-hidden", "true")
    .children(
      h.div.class(`cover-drawn cover-${colourOf(release.artist + release.title)}`).children(
        h.span.class("cover-artist").attr("dir", "auto").children(artist),
        h.span
          .class(`cover-title ${sizeOf(title)}`)
          .attr("dir", "auto")
          .children(title),
      ),
      release.coverUrl !== null &&
        h.img
          .key(release.coverUrl)
          .attrs({ src: release.coverUrl, alt: "", referrerpolicy: "no-referrer", draggable: "false" })
          .onMount(SpareImage({}).pipe(Mount.map(() => Component.noop))),
    );
};

export const vinyl = <M>(h: Html.H<M>) =>
  h.div.class("vinyl").attr("aria-hidden", "true").children(h.div.class("vinyl-label").children("PICKY"));

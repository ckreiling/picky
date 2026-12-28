import { spellingsOf } from "@picky/contracts";
import type { Html } from "effect/ui/html";

/** Letters about as wide as they are tall, such as Japanese, Chinese and Korean ones. */
const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uff60]/gu;

const widthOf = (text: string) => text.length + (text.match(WIDE)?.length ?? 0);

/** How small to set a name, so that a long one still leaves room for the rest. */
export const sizeOf = (text: string) => {
  const width = widthOf(text);
  return width > 70 ? "longest" : width > 38 ? "longer" : width > 22 ? "long" : "";
};

/**
 * A title or an artist in every spelling the catalog has. The first one leads,
 * and each runs in the direction its own script reads.
 */
export const spellings = <M>(h: Html.H<M>, name: string) => {
  const [first, ...others] = spellingsOf(name);
  return [
    h.span.key("first").class("spelling").attr("dir", "auto").children(first),
    ...others.map((other) =>
      h.span
        .key(other)
        .class(`spelling other ${sizeOf(other)}`)
        .attr("dir", "auto")
        .children(other),
    ),
  ];
};

export const firstSize = (name: string) => sizeOf(spellingsOf(name)[0]);

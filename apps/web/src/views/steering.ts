import type { Crate, Direction, ThreadRef } from "@picky/contracts";
import { shortName } from "@picky/contracts";
import type { Html } from "effect/ui/html";

import { icon } from "../ui/icon.ts";
import { lastingText, readingText } from "./direction.ts";

const count = (records: number) => `${records} ${records === 1 ? "record" : "records"}`;

/** Whether there is something to find, and not only something to leave out or a way to look. */
const isSeeking = (direction: Direction | null, following: ReadonlyArray<ThreadRef>) =>
  following.length > 0 || (direction !== null && direction.reading.search !== "");

/** How the crate answers what the listener asked for, starting with the record they look at. */
export const answerText = ({ dig, direction, next, sleeve, steering }: Crate) => {
  const { currentFits, following, nextFits, waiting } = steering;
  if (sleeve === null) return "";
  if (!isSeeking(direction, following)) {
    return [
      direction?.reading.deep === true ? "Every dig now looks past the records everyone wants." : "",
      (direction?.reading.avoid.length ?? 0) > 0
        ? "No more records like that come in. Any you kept for later stay at the back."
        : "",
    ]
      .filter((text) => text !== "")
      .join(" ");
  }
  if (currentFits) {
    return waiting === 0
      ? `This record fits.${dig.digging ? " Digging for more like it…" : ""}`
      : `This record fits, and so ${waiting === 1 ? "does 1" : `do ${waiting}`} behind it.`;
  }
  const held =
    direction !== null && direction.reading.search !== "" && following.length > 0
      ? "This one does not fit your direction. It stays until you decide."
      : "This one does not fit. It stays until you decide.";
  if (nextFits && next !== null) {
    return `${held} Next: ${shortName(next.title)} by ${shortName(next.artist)}.`;
  }
  if (waiting > 0) return `${held} ${count(waiting)} further back ${waiting === 1 ? "does" : "do"} fit.`;
  return dig.digging ? `${held} Digging for records that do…` : "Nothing in the crate fits this yet.";
};

/** What the listener asked for, how the crate answers it, and the ways out. */
export const steeringPanel = <M>(
  h: Html.H<M>,
  crate: Crate,
  options: {
    readonly isBusy: boolean;
    readonly onClear: M;
    readonly onSkip: M;
    readonly onDig: M;
    readonly onUnfollow: (thread: ThreadRef) => M;
  },
) => {
  const { dig, direction, sleeve, steering } = crate;
  const { currentFits, following, nextFits, waiting } = steering;
  if (direction === null && following.length === 0) return null;
  const answer = answerText(crate);
  const canSkip = sleeve !== null && !currentFits && nextFits;
  const canDig = !dig.digging && waiting === 0 && !currentFits && isSeeking(direction, following);
  return h.section
    .class("steering")
    .attr("aria-label", "What you asked for")
    .children(
      direction !== null &&
        h.div
          .key("direction")
          .class("direction")
          .children(
            h.p(
              h.strong.attr("dir", "auto").children(`“${direction.text}”`),
              " ",
              h.span(`${readingText(direction.reading)}. ${lastingText(direction)}.`),
            ),
            h.button.class("link").attr("type", "button").on("click", options.onClear).children("Clear"),
          ),
      following.length > 0 &&
        h.div
          .key("following")
          .class("following")
          .children(
            h.span("Following"),
            following.map((thread) =>
              h.button
                .key(thread.id)
                .class("chip")
                .attrs({
                  type: "button",
                  "aria-label": `Stop following ${thread.name}`,
                  title: "Stop following",
                })
                .on("click", options.onUnfollow(thread))
                .children(h.span.attr("dir", "auto").children(thread.name), icon(h, "close")),
            ),
          ),
      answer !== "" &&
        h.div
          .key("answer")
          .class(dig.digging ? "answer digging" : "answer")
          .children(
            h.p(answer),
            canSkip &&
              h.button
                .key("skip")
                .class("outlined primary")
                .attr("type", "button")
                .disabled(options.isBusy)
                .on("click", options.onSkip)
                .children("Skip to it"),
            canDig &&
              h.button
                .key("dig")
                .class("outlined")
                .attr("type", "button")
                .on("click", options.onDig)
                .children("Dig for some"),
          ),
    );
};

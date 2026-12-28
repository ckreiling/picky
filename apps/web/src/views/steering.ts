import type { Crate, Direction, Follow, ThreadRef } from "@picky/contracts";
import { shortName } from "@picky/contracts";
import type { Html } from "effect/ui/html";

import { icon } from "../ui/icon.ts";
import { briefText } from "./direction.ts";

/** How many followed threads the panel lists at once. The rest is one press away. */
const MOST_LISTED = 2;

const waitingText = (count: number) => (count === 0 ? "" : `${count} waiting`);

/** Whether there is something to find, and not only something to leave out or a way to look. */
const isSeeking = (direction: Direction | null) => direction !== null && direction.reading.search !== "";

/** Whether the record on top is what one request asked for. Each request answers for itself. */
export interface Answer {
  readonly fits: boolean;
  readonly text: string;
}

/** How the crate answers the direction, or `undefined` when that says only what to leave out or how to look. */
export const directionAnswer = ({ dig, direction, sleeve, steering }: Crate): Answer | undefined => {
  if (sleeve === null || !isSeeking(direction)) return undefined;
  const { currentFits, waiting } = steering;
  if (currentFits) {
    return { fits: true, text: ["This record fits", waitingText(waiting)].filter(Boolean).join(" · ") };
  }
  if (waiting > 0) return { fits: false, text: `Not this record · ${waitingText(waiting)}` };
  return {
    fits: false,
    text: `Not this record · ${dig.digging ? "Digging for some…" : "Nothing in the crate fits yet"}`,
  };
};

/** What a direction without a search does. */
const quietText = (direction: Direction | null) =>
  direction === null || isSeeking(direction)
    ? ""
    : [
        direction.reading.deep ? "Every dig now looks past the records everyone wants." : "",
        direction.reading.avoid.length > 0
          ? "No more records like that come in. Any you kept for later stay at the back."
          : "",
      ]
        .filter((text) => text !== "")
        .join(" ");

/** How the crate answers one followed thread. */
export const followAnswer = ({ here, waiting }: Follow, { sleeve }: Crate): Answer => {
  const more = waitingText(waiting);
  if (here) return { fits: true, text: ["On this record", more].filter(Boolean).join(" · ") };
  if (waiting > 0) return { fits: false, text: sleeve === null ? more : `Not on this record · ${more}` };
  // A dig looks for a few of them at a time, so do not promise that this one is among those.
  return { fits: false, text: "None in the crate yet" };
};

/** What the closed part of the list holds, without hiding that this record is on one of them. */
const restText = (rest: ReadonlyArray<Follow>) => {
  const here = rest.filter((follow) => follow.here).length;
  return `${rest.length} more you follow${here === 0 ? "" : `, ${here} on this record`}`;
};

/** What the listener asked for, each request with its own answer, and the ways out. */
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
  const { dig, direction, next, sleeve, steering } = crate;
  const { currentFits, following, nextFits, waiting } = steering;
  if (direction === null && following.length === 0) return null;
  const isAsking = isSeeking(direction) || following.length > 0;
  const isMissing = sleeve !== null && !currentFits && isAsking;
  const answered = directionAnswer(crate);
  const quiet = quietText(direction);
  // Those on the record in view come first, so what is said about it is never hidden.
  const sorted = following.toSorted((a, b) => Number(b.here) - Number(a.here));
  const rest = sorted.slice(MOST_LISTED);
  const verdict = ({ fits, text }: Answer) =>
    h.span.class(fits ? "answer fits" : "answer").children(fits && icon(h, "check"), h.span(text));

  const followed = (follow: Follow) =>
    h.li
      .key(follow.thread.id)
      .class("follow")
      .children(
        h.span
          .class("follow-name")
          .children("Following ", h.strong.attr("dir", "auto").children(follow.thread.name)),
        h.button
          .class("link")
          .attrs({ type: "button", "aria-label": `Stop following ${follow.thread.name}` })
          .on("click", options.onUnfollow(follow.thread))
          .children("Stop"),
        verdict(followAnswer(follow, crate)),
      );

  /** The way to what was asked for, when the record on top is something else. */
  const onward = () =>
    isMissing && nextFits && next !== null
      ? h.div
          .key("skip")
          .class("onward")
          .children(
            h.p("Next: ", h.strong(shortName(next.title)), ` by ${shortName(next.artist)}`),
            h.button
              .class("outlined primary")
              .attrs({ type: "button", title: "Keeps this record for later, without a vote" })
              .disabled(options.isBusy)
              .on("click", options.onSkip)
              .children("Skip to it"),
          )
      : isMissing &&
        !dig.digging &&
        waiting === 0 &&
        h.div
          .key("dig")
          .class("onward")
          .children(
            h.p("This record stays until you decide."),
            h.button
              .class("outlined")
              .attr("type", "button")
              .on("click", options.onDig)
              .children("Dig for some"),
          );

  return h.section
    .key("steering")
    .class("steering")
    .attr("aria-label", "What you asked for")
    .children(
      direction !== null &&
        h.div
          .key("direction")
          .class("request")
          .children(
            h.div
              .class("request-line")
              .children(
                h.strong.attr("dir", "auto").children(`“${direction.text}”`),
                h.button.class("link").attr("type", "button").on("click", options.onClear).children("Clear"),
              ),
            h.p.class("request-reading").children(briefText(direction)),
            answered !== undefined && verdict(answered),
            quiet !== "" && h.p.key("quiet").children(quiet),
            isSeeking(direction) && onward(),
          ),
      following.length > 0 &&
        h.div
          .key("following")
          .class("request")
          .children(
            h.ul.children(sorted.slice(0, MOST_LISTED).map(followed)),
            rest.length > 0 &&
              h.details
                .key("rest")
                .class("rest")
                .children(
                  h.summary.class("link").children(restText(rest)),
                  h.ul.children(rest.map(followed)),
                ),
            !isSeeking(direction) && onward(),
          ),
    );
};

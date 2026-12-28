import type { AlbumKey, Crate, Direction, Follow, Match, ThreadRef } from "@picky/contracts";
import { isMoodGuessed, shortName } from "@picky/contracts";
import { DateTime } from "effect";
import type { Html } from "effect/ui/html";

import { icon } from "../ui/icon.ts";
import { briefText } from "./direction.ts";
import { browseButton, guessText, matchesOf } from "./matches.ts";
import { cover } from "./sleeve.ts";

/** How many followed threads the panel lists at once. The rest is one press away. */
const MOST_LISTED = 2;

const waitingText = (count: number) => (count === 0 ? "" : `${count} waiting`);

/** Whether there is something to find, and not only something to leave out or a way to look. */
const isSeeking = (direction: Direction | null) => direction !== null && direction.reading.search !== "";

/** Whether the record on top is what one request asked for. Each request answers for itself. */
export interface Verdict {
  /** A guess fits as well, but nobody can check it. */
  readonly fits: "yes" | "guess" | "no";
  readonly text: string;
}

/** Whether the mood is a guess or not even that. What the guess goes by is in the note. */
export const moodAnswer = (match: Match) => {
  if (match.mood === null) return "";
  return isMoodGuessed(match) ? "Mood: a guess" : "Mood: unknown";
};

/** Why nothing that fits is here yet. */
const missingText = ({ dig, steering: { kept } }: Crate) => {
  const { digging, last, nextTryAt, progress } = dig;
  // After what was asked for it only fills up the crate, so there is nothing to wait for here.
  if (digging && progress?.isAnswering !== false) {
    return progress === null || progress.looked === 0
      ? "Digging for some…"
      : `Digging for some… ${progress.looked} looked at`;
  }
  if (last === null || last.problem === null) {
    // The listener put those there, so the page only leads to them from the list.
    if (kept.length > 0)
      return kept.length === 1
        ? "The one that fits waits at the back"
        : `${kept.length} that fit wait at the back`;
    return "Nothing in the crate fits yet";
  }
  return nextTryAt === null
    ? "The last dig failed"
    : `The last dig failed. Next try at ${DateTime.formatLocal(nextTryAt, { timeStyle: "medium" })}`;
};

/** How the crate answers the direction, or `undefined` when that says only what to leave out or how to look. */
export const directionAnswer = (crate: Crate): Verdict | undefined => {
  const { direction, sleeve, steering } = crate;
  const { answers, match } = steering;
  if (!isSeeking(direction)) return undefined;
  if (sleeve !== null && match !== null) {
    return match.facts.length > 0
      ? { fits: "yes", text: `This record fits: ${match.facts.join(", ")}` }
      : { fits: "guess", text: `This record may fit: ${guessText(match)}` };
  }
  const missing = answers.length > 0 ? "" : missingText(crate);
  return {
    fits: "no",
    text: [sleeve === null ? "" : "This record is not a match", missing]
      .filter((text) => text !== "")
      .join(" · "),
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
export const followAnswer = ({ here, waiting }: Follow, { sleeve }: Crate): Verdict => {
  const more = waitingText(waiting);
  if (here) return { fits: "yes", text: ["On this record", more].filter(Boolean).join(" · ") };
  if (waiting > 0) return { fits: "no", text: sleeve === null ? more : `Not on this record · ${more}` };
  // A dig looks for a few of them at a time, so do not promise that this one is among those.
  return { fits: "no", text: "None in the crate yet" };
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
    /** Whether a record is on its way or the page waits for what was just asked. Nothing leads anywhere then. */
    readonly isBusy: boolean;
    readonly onClear: (shown: string) => M;
    readonly onBrowse: M;
    /** Brings up one of the waiting records. The one on top waits at the back. */
    readonly onJump: (record: { readonly albumKey: AlbumKey }) => M;
    readonly onDig: M;
    readonly onUnfollow: (thread: ThreadRef) => M;
  },
) => {
  const { dig, direction, next, sleeve, steering } = crate;
  const { answers, currentFits, following, match, nextFits, waiting } = steering;
  if (direction === null && following.length === 0) return null;
  const answered = directionAnswer(crate);
  const mood = match === null ? "" : moodAnswer(match);
  const quiet = quietText(direction);
  // Those on the record in view come first, so what is said about it is never hidden.
  const sorted = following.toSorted((a, b) => Number(b.here) - Number(a.here));
  const rest = sorted.slice(MOST_LISTED);
  const verdict = ({ fits, text }: Verdict) =>
    h.span
      .class(fits === "yes" ? "answer fits" : "answer")
      .children(fits === "yes" && icon(h, "check"), h.span(text));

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

  /** A way on, with the record it leads to in plain sight. */
  const way = (
    says: string,
    does: string,
    to: { readonly albumKey: AlbumKey; readonly artist: string; readonly title: string } & {
      readonly coverUrl: string | null;
    },
  ) =>
    // Another record gets another button, so a press that began on one never ends on the other.
    h.div
      .key(`way-${to.albumKey}`)
      .class("onward way")
      .children(
        h.span.class("thumb").attr("aria-hidden", "true").children(cover(h, to)),
        h.p(
          says,
          " ",
          h.strong.attr("dir", "auto").children(shortName(to.title)),
          ` by ${shortName(to.artist)}`,
        ),
        h.button
          .class("outlined primary")
          .attrs({
            type: "button",
            title: "Keeps the record on top for later, without a vote",
            "aria-label": `${does}: ${shortName(to.title)}`,
          })
          .disabled(options.isBusy)
          .on("click", options.onJump(to))
          .children(does),
      );
  const digForSome = () =>
    h.div
      .key("dig")
      .class("onward")
      .children(
        h.p("This record stays until you decide."),
        h.button
          .class("outlined")
          .attr("type", "button")
          .disabled(options.isBusy)
          .on("click", options.onDig)
          .children("Dig for some"),
      );

  /** The way to what the direction asks for: any match first, and from one of unknown mood to a guess. */
  const towardsAnswer = () => {
    if (sleeve === null) return false;
    const [first] = answers;
    if (match === null)
      return first === undefined ? !dig.digging && digForSome() : way("Next match:", "Skip to it", first);
    if (match.mood === null || isMoodGuessed(match)) return false;
    const guess = answers.find((other) => isMoodGuessed(other.match));
    return guess !== undefined && way("Closer to the mood, a guess:", "Try it", guess);
  };

  /** The way to a followed thread, when the record on top is on none. */
  const towardsThread = () => {
    if (sleeve === null || currentFits) return false;
    if (nextFits && next !== null) return way("Next:", "Skip to it", next);
    return !dig.digging && waiting === 0 && digForSome();
  };

  return h.section
    .key("steering")
    .class("steering")
    .attrs({ "aria-label": "What you asked for", "aria-busy": `${options.isBusy}` })
    .children(
      direction !== null &&
        h.div
          .key("direction")
          .class("request")
          .children(
            h.div.class("request-line").children(
              h.strong.attr("dir", "auto").children(`“${direction.text}”`),
              // Another direction gets another button, so a press that began on one never clears the other.
              h.button
                .key(`clear-${direction.text}`)
                .class("link")
                .attr("type", "button")
                .on("click", options.onClear(direction.text))
                .children("Clear"),
            ),
            h.p.class("request-reading").children(briefText(direction)),
            answered !== undefined &&
              answered.text !== "" &&
              h.div
                .key("verdict")
                .class("verdict-line")
                .children(
                  verdict(answered),
                  mood !== "" && h.span.key("mood").class("guess-mark").children(mood),
                ),
            quiet !== "" && h.p.key("quiet").children(quiet),
            isSeeking(direction) && towardsAnswer(),
            matchesOf(crate).length > 0 && browseButton(h, crate, options.onBrowse),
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
            !isSeeking(direction) && towardsThread(),
          ),
    );
};

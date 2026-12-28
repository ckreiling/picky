import type { AlbumKey, Answer, Crate, Direction, Follow, Match, ThreadRef } from "@picky/contracts";
import { shortName } from "@picky/contracts";
import { DateTime } from "effect";
import type { Html } from "effect/ui/html";

import { icon } from "../ui/icon.ts";
import { briefText } from "./direction.ts";

/** How many followed threads the panel lists at once. The rest is one press away. */
const MOST_LISTED = 2;
/** How many answers the list names. They come up by themselves after these. */
const MOST_ANSWERS = 8;

const nameOf = ({ artist, title }: { readonly artist: string; readonly title: string }) =>
  `${shortName(title)} by ${shortName(artist)}`;

const waitingText = (count: number) => (count === 0 ? "" : `${count} waiting`);

/** Whether there is something to find, and not only something to leave out or a way to look. */
const isSeeking = (direction: Direction | null) => direction !== null && direction.reading.search !== "";

/** Whether the record on top is what one request asked for. Each request answers for itself. */
export interface Verdict {
  /** A guess fits as well, but nobody can check it. */
  readonly fits: "yes" | "guess" | "no";
  readonly text: string;
}

/** Why a record answers, with what the catalog says apart from what Picky guesses. */
const matchText = ({ byMeaning, facts, found, guesses }: Match) =>
  [
    facts.join(", "),
    found === null ? "" : `A guess: ${found}`,
    guesses.length === 0
      ? ""
      : `${facts.length === 0 && found === null ? "A guess" : "mood guess"}: ${guesses.join(", ")}`,
    // The guesses say so themselves.
    byMeaning && found === null && guesses.length === 0 ? "found by meaning" : "",
  ]
    .filter((part) => part !== "")
    .join(" · ");

/** What is known about the mood of the record on top, when the catalog says that the rest fits. */
export const moodAnswer = ({ facts, guesses, unheard }: Match) => {
  if (facts.length === 0) return "";
  if (guesses.length > 0) return `Mood guess: ${guesses.join(", ")}`;
  return unheard.length === 0 ? "" : `Mood unknown: nothing says ${unheard.join(", ")}`;
};

/** Why nothing that fits is here yet. */
const missingText = ({ dig }: Crate) => {
  const { digging, last, nextTryAt, progress } = dig;
  // After what was asked for it only fills up the crate, so there is nothing to wait for here.
  if (digging && progress?.isAnswering !== false) {
    return progress === null || progress.looked === 0
      ? "Digging for some…"
      : `Digging for some… ${progress.looked} looked at`;
  }
  if (last === null || last.problem === null) return "Nothing in the crate fits yet";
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
      : {
          fits: "guess",
          text: `This record may fit, a guess: ${[match.found, ...match.guesses].filter((why) => why !== null).join(", ")}`,
        };
  }
  const missing = answers.length > 0 ? "" : missingText(crate);
  return {
    fits: "no",
    text: [sleeve === null ? "" : "Not this record", missing].filter((text) => text !== "").join(" · "),
  };
};

/** How many fit, and how many only may: with no fact to go by, nobody can say that one does. */
export const fitText = (answers: ReadonlyArray<Answer>, what = "") => {
  const fit = answers.filter(({ match }) => match.facts.length > 0).length;
  const may = answers.length - fit;
  return [
    fit === 0 ? "" : `${fit}${what} ${fit === 1 ? "fits" : "fit"}`,
    may === 0 ? "" : `${may}${fit === 0 ? what : ""} may fit`,
  ]
    .filter((text) => text !== "")
    .join(", ");
};

/** How many records wait for the direction, and how many of those by a guess. */
export const answersText = (answers: ReadonlyArray<Answer>) => {
  const meant = answers.filter(({ match }) => match.byMeaning).length;
  const guesses = answers.filter(({ match }) => match.facts.length > 0 && match.guesses.length > 0).length;
  const count = fitText(answers, " waiting");
  if (meant > 0) return `${count}, ${meant} found by meaning`;
  return guesses === 0 ? count : `${count}, ${guesses} with a mood guess`;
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
    readonly isBusy: boolean;
    readonly onClear: M;
    /** Brings up one of the waiting records. The one on top waits at the back. */
    readonly onJump: (record: { readonly albumKey: AlbumKey }) => M;
    readonly onDig: M;
    readonly onUnfollow: (thread: ThreadRef) => M;
  },
) => {
  const { dig, direction, next, sleeve, steering } = crate;
  const { answers, currentFits, following, hasMeaning, match, nextFits, waiting } = steering;
  if (direction === null && following.length === 0) return null;
  // What was found by meaning is always on the list, wherever it waits.
  const listed = answers.filter(({ match }, position) => position < MOST_ANSWERS || match.byMeaning);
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

  const way = (key: string, says: string, does: string, message: M) =>
    h.div
      .key(key)
      .class("onward")
      .children(
        h.p(says),
        h.button
          .class("outlined primary")
          .attrs({ type: "button", title: "Keeps this record for later, without a vote" })
          .disabled(options.isBusy)
          .on("click", message)
          .children(does),
      );
  const digForSome = () =>
    h.div
      .key("dig")
      .class("onward")
      .children(
        h.p("This record stays until you decide."),
        h.button.class("outlined").attr("type", "button").on("click", options.onDig).children("Dig for some"),
      );

  /** The way to what the direction asks for: any answer first, and from one without a mood to one with. */
  const towardsAnswer = () => {
    if (sleeve === null) return false;
    const [first] = answers;
    if (match === null) {
      if (first !== undefined)
        return way("skip", `Next: ${nameOf(first)}`, "Skip to it", options.onJump(first));
      return !dig.digging && digForSome();
    }
    const guess =
      match.guesses.length > 0 ? undefined : answers.find((other) => other.match.guesses.length > 0);
    return (
      guess !== undefined &&
      way("guess", `Closer to the mood, a guess: ${nameOf(guess)}`, "Try it", options.onJump(guess))
    );
  };

  /** The way to a followed thread, when the record on top is on none. */
  const towardsThread = () => {
    if (sleeve === null || currentFits) return false;
    if (nextFits && next !== null)
      return way("skip", `Next: ${nameOf(next)}`, "Skip to it", options.onJump(next));
    return !dig.digging && waiting === 0 && digForSome();
  };

  /** All that waits for the direction, each with why, so a find by meaning is one press away. */
  const answerList = () =>
    h.details
      .key("answers")
      .class("rest answers")
      .children(
        h.summary.class("link").children(answersText(answers)),
        h.ul.children(
          listed.map((other) =>
            h.li
              .key(other.albumKey)
              .children(
                h.button
                  .class("link")
                  .attrs({ type: "button", title: "Bring it up now", dir: "auto" })
                  .disabled(options.isBusy)
                  .on("click", options.onJump(other))
                  .children(nameOf(other)),
                h.span.children(matchText(other.match)),
              ),
          ),
        ),
        answers.length > listed.length &&
          h.p.key("more").children(`${answers.length - listed.length} more come up after these.`),
        direction !== null &&
          direction.reading.moods.length > 0 &&
          !hasMeaning &&
          h.p
            .key("meaning")
            .children("No search by meaning is set up, so moods are guessed from titles and tags."),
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
            answered !== undefined && answered.text !== "" && verdict(answered),
            mood !== "" && h.p.key("mood").class("mood").children(mood),
            quiet !== "" && h.p.key("quiet").children(quiet),
            isSeeking(direction) && towardsAnswer(),
            answers.length > 0 && answerList(),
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

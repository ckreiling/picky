import {
  type AlbumKey,
  type Answer,
  type Crate,
  isMoodGuessed,
  type Match,
  shortName,
} from "@picky/contracts";
import type { Html } from "effect/ui/html";

import { icon } from "../ui/icon.ts";
import { modal } from "./dialog.ts";
import { joined } from "./facts.ts";
import { cover } from "./sleeve.ts";

const list = (words: ReadonlyArray<string>) =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** What a mood goes by, in a few words, for a record that no fact speaks for. */
const hintText = ({ mood }: Match) => {
  const [best] = mood?.hints ?? [];
  switch (best?._tag) {
    case "Meaning":
      return "its catalog entry is close to your words";
    case "Tags":
      return `it is tagged ${list(best.tags)}`;
    case "Title":
      return `“${best.word}” is in its title, a hint at most`;
    case undefined:
      return "";
  }
};

/** Why a record without a fact for it may answer. */
export const guessText = (match: Match) => match.found ?? hintText(match);

/** All that a guess at the mood goes by, for who wants to weigh it. Nothing when there is no guess. */
export const moodSource = (match: Match) => {
  if (!isMoodGuessed(match) || match.mood === null) return "";
  const parts = match.mood.hints.map((hint) => {
    switch (hint._tag) {
      case "Meaning":
        return "A search by meaning put this entry among the closest to your words. It compares what the catalog says, not how the record sounds.";
      case "Tags":
        return `Tagged ${list(hint.tags)}, which often go with “${list(hint.moods)}”.`;
      case "Title":
        return `“${hint.word}” is in the title, which is a hint at most.`;
    }
  });
  return parts.join(" ");
};

/** How many fit, and how many only may: with no fact to go by, nobody can say that one does. */
export const fitText = (answers: ReadonlyArray<Answer>) => {
  const fit = answers.filter(({ match }) => match.facts.length > 0).length;
  const may = answers.length - fit;
  return [fit === 0 ? "" : `${fit} ${fit === 1 ? "fits" : "fit"}`, may === 0 ? "" : `${may} may fit`]
    .filter((text) => text !== "")
    .join(", ");
};

/** All that answers the direction behind the record on top, those put at the back last. */
export const matchesOf = ({ steering: { answers, kept } }: Crate) => [...answers, ...kept];

export const matchCount = (count: number) => `${count} ${count === 1 ? "match" : "matches"}`;

interface Group {
  readonly key: string;
  readonly title: string;
  /** What is known and what is guessed about all of them, said once. */
  readonly says: string;
  readonly answers: ReadonlyArray<Answer>;
}

/** The facts that all of them have, in the order of the first. */
const sharedFacts = (answers: ReadonlyArray<Answer>) =>
  (answers[0]?.match.facts ?? []).filter((fact) => answers.every(({ match }) => match.facts.includes(fact)));

const factsText = (answers: ReadonlyArray<Answer>) => {
  const shared = sharedFacts(answers);
  return shared.length === 0
    ? "The catalog lists each of these for what you asked."
    : `In the catalog: ${shared.join(", ")}.`;
};

const isBy = (tag: string) => (answer: Answer) =>
  isMoodGuessed(answer.match) && answer.match.mood?.hints[0]?._tag === tag;

const group = (key: string, title: string, says: string, of: ReadonlyArray<Answer>): Group => ({
  key,
  title,
  says: key === "maybe" || key === "kept" ? says : `${factsText(of)} ${says}`.trim(),
  answers: of,
});

/** The matches by how much is known. What holds for a whole group is said once, above it. */
export const groupsOf = ({
  answers,
  kept,
}: Pick<Crate["steering"], "answers" | "kept">): ReadonlyArray<Group> => {
  const known = answers.filter(({ match }) => match.facts.length > 0);
  const plain = known.filter(({ match }) => !isMoodGuessed(match));
  const asksMood = plain.some(({ match }) => match.mood !== null);
  return [
    group(
      "meaning",
      "Fit, and close in meaning",
      "The mood is a guess: a search by meaning found these entries closest to your words.",
      known.filter(isBy("Meaning")),
    ),
    group(
      "tags",
      "Fit, with tags that lean your way",
      "The mood is a guess, from what else each is tagged.",
      known.filter(isBy("Tags")),
    ),
    group(
      "facts",
      asksMood ? "Fit, mood unknown" : "Fit",
      asksMood ? "Nothing there says how they feel." : "",
      plain,
    ),
    group(
      "maybe",
      "May fit",
      "A guess: a search or a hint led here, but no tag says that they fit.",
      answers.filter(({ match }) => match.facts.length === 0),
    ),
    group("kept", "At the back", "You put these off without a vote. They answer it too.", kept),
  ].filter(({ answers: of }) => of.length > 0);
};

/** What tells one from the others in its group. */
const captionOf = ({ country, match, year }: Answer, shared: ReadonlyArray<string>) =>
  joined([
    country,
    year,
    ...match.facts.filter((fact) => !shared.includes(fact) && fact !== country && fact !== `${year}`),
  ]);

/** The covers of a few that wait, one behind the other. */
const stack = <M>(h: Html.H<M>, answers: ReadonlyArray<Answer>) =>
  h.span
    .class("stack")
    .attr("aria-hidden", "true")
    .children(
      answers
        .slice(0, 4)
        .map((answer) => h.span.key(answer.albumKey).class("thumb").children(cover(h, answer))),
    );

/**
 * Every match as a wall of covers. It shows the ones that were there when it
 * was opened, in their places, so nothing moves under a finger while a dig
 * adds more. Those are one press away.
 */
export const matchesDialog = <M>(
  h: Html.H<M>,
  crate: Crate,
  options: {
    /** The matches in view, or `null` when it is closed. */
    readonly shown: ReadonlyArray<AlbumKey> | null;
    readonly isBusy: boolean;
    readonly onClose: M;
    readonly onShowAll: M;
    /** Brings one up. The record on top goes to the back. */
    readonly onJump: (record: { readonly albumKey: AlbumKey }) => M;
  },
) => {
  const { direction, sleeve, steering } = crate;
  const { shown } = options;
  const all = matchesOf(crate);
  const placeOf = new Map((shown ?? []).map((albumKey, place) => [albumKey, place]));
  const inPlace = (answers: ReadonlyArray<Answer>) =>
    answers
      .filter(({ albumKey }) => placeOf.has(albumKey))
      .toSorted((a, b) => (placeOf.get(a.albumKey) ?? 0) - (placeOf.get(b.albumKey) ?? 0));
  const fresh = all.filter(({ albumKey }) => !placeOf.has(albumKey)).length;
  const groups = groupsOf({ answers: inPlace(steering.answers), kept: inPlace(steering.kept) });
  const tile = (shared: ReadonlyArray<string>) => (answer: Answer) =>
    h.li.key(answer.albumKey).children(
      h.button
        .attrs({ type: "button", "aria-label": `Bring up ${answer.title} by ${answer.artist}` })
        .disabled(options.isBusy)
        .on("click", options.onJump(answer))
        .children(
          cover(h, answer),
          h.strong.attr("dir", "auto").children(shortName(answer.title)),
          h.span.attr("dir", "auto").children(shortName(answer.artist)),
          h.span.class("tile-facts").children(captionOf(answer, shared)),
        ),
    );
  return modal(h, {
    open: shown !== null,
    label: "Matches",
    size: "wide",
    onClose: options.onClose,
    children: shown !== null && [
      h.h2.key("title").children(matchCount(all.length - fresh)),
      direction !== null && h.p.key("asked").attr("dir", "auto").children(`“${direction.text}”`),
      sleeve !== null &&
        h.p
          .key("top")
          .class("on-top-now")
          .children(
            h.span.class("thumb").attr("aria-hidden", "true").children(cover(h, sleeve.release)),
            h.span(
              "On top now: ",
              h.strong.attr("dir", "auto").children(shortName(sleeve.release.title)),
              ". Pick another and this one goes to the back, without a vote.",
            ),
          ),
      fresh > 0 &&
        h.button
          .key("fresh")
          .class("outlined primary")
          .attr("type", "button")
          .on("click", options.onShowAll)
          .children(`Show ${fresh} more just found`),
      all.length === 0 && h.p.key("none").children("Nothing in the crate fits any more."),
      ...groups.map(({ answers, key, says, title }) =>
        h.section
          .key(key)
          .class("match-group")
          .attr("aria-label", title)
          .children(
            h.h3(title, " ", h.span.class("mono").children(`${answers.length}`)),
            h.p(says),
            h.ul.class("grid").children(answers.map(tile(key === "kept" ? [] : sharedFacts(answers)))),
          ),
      ),
      direction !== null &&
        direction.reading.moods.length > 0 &&
        !steering.hasMeaning &&
        h.p
          .key("meaning")
          .children("No search by meaning is set up, so a mood can only be guessed from tags."),
    ],
  });
};

/** The way into the wall of matches, with how much of it is a guess. */
export const browseButton = <M>(h: Html.H<M>, crate: Crate, onOpen: M) => {
  const all = matchesOf(crate);
  const guessed = crate.steering.answers.filter(
    ({ match }) => match.facts.length > 0 && isMoodGuessed(match),
  ).length;
  return h.button
    .key("browse")
    .class("browse")
    .attrs({ type: "button", "aria-haspopup": "dialog" })
    .on("click", onOpen)
    .children(
      stack(h, all),
      h.span
        .class("browse-text")
        .children(
          h.strong.children(`See ${matchCount(all.length)}`),
          guessed > 0 && h.span.key("guessed").children(`${guessed} with a guess at the mood`),
        ),
      icon(h, "browse"),
    );
};

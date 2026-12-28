import { type AlbumKey, Answer, type Crate, isMoodGuessed, type Match, shortName } from "@picky/contracts";
import { Schema } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import { FromTop } from "../ui/from-top.ts";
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

/** Which kind of guess at the mood a record has, by the best of its hints. */
const guessOf = ({ match }: Answer) => (isMoodGuessed(match) ? match.mood?.hints[0]?._tag : undefined);

const asksMood = (of: ReadonlyArray<Answer>) => of.some(({ match }) => match.mood !== null);

const facts = (of: ReadonlyArray<Answer>, says: string) => `${factsText(of)} ${says}`.trim();

/**
 * The matches by how much is known. What holds for a whole group is said once,
 * above it. Whether a fact speaks for them and what the mood goes by are two
 * questions, so each group answers both.
 */
export const groupsOf = ({
  answers,
  kept,
}: Pick<Crate["steering"], "answers" | "kept">): ReadonlyArray<Group> => {
  const known = answers.filter(({ match }) => match.facts.length > 0);
  const loose = answers.filter(({ match }) => match.facts.length === 0);
  const plain = known.filter((answer) => guessOf(answer) === undefined);
  const rest = loose.filter((answer) => guessOf(answer) === undefined);
  const near = known.filter((answer) => guessOf(answer) === "Meaning");
  const tagged = known.filter((answer) => guessOf(answer) === "Tags");
  const groups: ReadonlyArray<Group> = [
    {
      key: "meaning",
      title: "Fit, and close in meaning",
      says: facts(
        near,
        "The mood is a guess: a search by meaning found these entries closest to your words.",
      ),
      answers: near,
    },
    {
      key: "tags",
      title: "Fit, with tags that lean your way",
      says: facts(tagged, "The mood is a guess, from what else each is tagged."),
      answers: tagged,
    },
    {
      key: "facts",
      title: asksMood(plain) ? "Fit, mood unknown" : "Fit",
      says: facts(plain, asksMood(plain) ? "Nothing there says how they feel." : ""),
      answers: plain,
    },
    {
      key: "maybe-meaning",
      title: "May fit, close in meaning",
      says: "A guess: a search by meaning found these entries closest to your words. No fact speaks for them.",
      answers: loose.filter((answer) => guessOf(answer) === "Meaning"),
    },
    {
      key: "maybe-tags",
      title: "May fit, by their tags",
      says: "A guess at the mood, from two or more tags that often go with it.",
      answers: loose.filter((answer) => guessOf(answer) === "Tags"),
    },
    {
      key: "maybe",
      title: asksMood(rest) ? "May fit, mood unknown" : "May fit",
      says: "No fact speaks for these. Each says what led to it.",
      answers: rest,
    },
    {
      key: "kept",
      title: "At the back",
      says: "You put these off without a vote.",
      answers: kept,
    },
  ];
  return groups.filter(({ answers: of }) => of.length > 0);
};

/** What tells one from the others in its group. */
const captionOf = ({ country, match, year }: Answer, shared: ReadonlyArray<string>) =>
  joined([
    country,
    year,
    ...match.facts.filter((fact) => !shared.includes(fact) && fact !== country && fact !== `${year}`),
    // Where nothing was said above it, it says itself what led to it.
    match.facts.length === 0 && !isMoodGuessed(match) ? guessText(match) : null,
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

/** The matches at one moment, with what was asked for then. */
export const Wall = Schema.Struct({
  text: Schema.NullOr(Schema.String),
  answers: Schema.Array(Answer),
  kept: Schema.Array(Answer),
});
export type Wall = typeof Wall.Type;

export const wallOf = ({ direction, steering: { answers, kept } }: Crate): Wall => ({
  text: direction?.text ?? null,
  answers,
  kept,
});

/** Whether something else is asked for by now, so that what the wall says about its records no longer holds. */
const isOld = (wall: Wall, { direction }: Crate) => wall.text !== (direction?.text ?? null);

/** What the crate has by now that the open wall does not show yet. */
const sinceThen = (wall: Wall, crate: Crate) => {
  if (isOld(wall, crate)) return crate.direction === null ? "" : "Show what fits now";
  const before = new Map([...wall.answers, ...wall.kept].map((answer) => [answer.albumKey, guessOf(answer)]));
  const now = matchesOf(crate);
  const fresh = now.filter(({ albumKey }) => !before.has(albumKey)).length;
  if (fresh > 0) return `Show ${fresh} more just found`;
  // The search by meaning is slower, and often comes close to one that is here already.
  const isBetter = now.some(
    (answer) => guessOf(answer) !== undefined && before.get(answer.albumKey) !== guessOf(answer),
  );
  return isBetter ? "Sort again, more is known now" : "";
};

/**
 * Every match as a wall of covers. It stays as it was when it was opened, so
 * nothing moves under a finger while a dig adds more or learns more about one.
 * That is one press away, in a line that is always there.
 */
export const matchesDialog = <M>(
  h: Html.H<M>,
  crate: Crate,
  options: {
    /** `null` when it is closed. */
    readonly wall: Wall | null;
    readonly isBusy: boolean;
    readonly onClose: M;
    readonly onShowAll: M;
    /** Brings one up. The record on top goes to the back. */
    readonly onJump: (record: { readonly albumKey: AlbumKey }) => M;
  },
) => {
  const { dig, direction, sleeve, steering } = crate;
  const { wall } = options;
  const here = new Set(matchesOf(crate).map(({ albumKey }) => albumKey));
  const tile = (shared: ReadonlyArray<string>, isBusy: boolean) => (answer: Answer) =>
    h.li.key(answer.albumKey).children(
      h.button
        .attrs({
          type: "button",
          "aria-label": `Bring up ${answer.title} by ${answer.artist}`,
          // The label takes the place of the text inside, so what is known about it has to be named too.
          "aria-describedby": `match-${answer.albumKey}`,
        })
        // One that was judged or is on top by now keeps its place, so the others do too.
        .disabled(isBusy || !here.has(answer.albumKey))
        .on("click", options.onJump(answer))
        .children(
          cover(h, answer),
          h.strong.attr("dir", "auto").children(shortName(answer.title)),
          h.span.attr("dir", "auto").children(shortName(answer.artist)),
          h.span
            .class("tile-facts")
            .attr("id", `match-${answer.albumKey}`)
            .children(captionOf(answer, shared)),
        ),
    );
  const content = (shown: Wall) => {
    const old = isOld(shown, crate);
    const count = shown.answers.length + shown.kept.length;
    const more = sinceThen(shown, crate);
    return [
      h.h2
        .key("title")
        .onMount(FromTop({ text: shown.text ?? "" }).pipe(Mount.map(() => Component.noop)))
        .children(matchCount(count)),
      shown.text !== null && h.p.key("asked").attr("dir", "auto").children(`“${shown.text}”`),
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
      h.div
        .key("since")
        .class("since")
        .children(
          more === ""
            ? h.span
                .key("none")
                .children(
                  old
                    ? "You no longer ask for this."
                    : dig.digging
                      ? "The dig goes on. What it finds shows up here."
                      : "These are all.",
                )
            : h.button
                .key("more")
                .class("outlined primary")
                .attr("type", "button")
                .on("click", options.onShowAll)
                .children(more),
        ),
      ...groupsOf(shown).map(({ answers, key, says, title }) =>
        h.section
          .key(key)
          .class("match-group")
          .attr("aria-label", title)
          .children(
            h.h3(title, " ", h.span.class("mono").children(`${answers.length}`)),
            h.p(says),
            h.ul
              .class("grid")
              .children(answers.map(tile(key === "kept" ? [] : sharedFacts(answers), options.isBusy || old))),
          ),
      ),
      direction !== null &&
        direction.reading.moods.length > 0 &&
        !steering.hasMeaning &&
        h.p
          .key("meaning")
          .children("No search by meaning is set up, so a mood can only be guessed from tags."),
    ];
  };
  return modal(h, {
    open: wall !== null,
    label: "Matches",
    size: "wide",
    onClose: options.onClose,
    children: wall !== null && content(wall),
  });
};

/** The way into the wall of matches, with how much of it is a guess. */
export const browseButton = <M>(h: Html.H<M>, crate: Crate, onOpen: M) => {
  const all = matchesOf(crate);
  const guessed = all.filter(({ match }) => isMoodGuessed(match)).length;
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

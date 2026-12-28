import type { Direction, Reading } from "@picky/contracts";

const list = (items: ReadonlyArray<string>) => items.join(", ");

const span = ({ years }: Reading) =>
  years === null ? "" : years.from === years.to ? `${years.from}` : `${years.from}–${years.to}`;

/** What the catalog can be asked for: exact facts, and never a mood. */
const factsOf = (reading: Reading) =>
  [
    list([...reading.styles, ...reading.genres]),
    list(reading.countries),
    span(reading),
    reading.deep ? "less obvious records" : "",
  ].filter((part) => part !== "");

/** What Picky made of the listener's words, so a misunderstanding shows at once. */
export const readingText = (reading: Reading) => {
  const { avoid, moods, search } = reading;
  const wanted = factsOf(reading);
  const looking =
    wanted.length > 0
      ? `Looking for ${wanted.join(" · ")}`
      : search === ""
        ? avoid.length === 0
          ? "Nothing to look for in these words"
          : ""
        : moods.length === 0
          ? `Searching the catalog for “${search}”`
          : "";
  const guessing = moods.length === 0 ? "" : `Guessing at the mood: ${list(moods)}`;
  const avoiding = avoid.length === 0 ? "" : `Leaving out ${list(avoid)}`;
  return [looking, guessing, avoiding].filter((part) => part !== "").join(". ");
};

/** The same in one line, for next to the listener's own words, with how long it lasts. */
export const briefText = ({ reading, votesLeft }: Direction) => {
  const { avoid, moods } = reading;
  const parts = [
    ...factsOf(reading),
    moods.length === 0 ? "" : `mood: ${list(moods)}`,
    avoid.length === 0 ? "" : `no ${list(avoid)}`,
  ].filter((part) => part !== "");
  return [
    ...(parts.length === 0 ? [readingText(reading)] : parts),
    votesLeft === null
      ? "until you change it"
      : `for ${votesLeft} more ${votesLeft === 1 ? "record" : "records"}`,
  ].join(" · ");
};

export const lastingText = ({ votesLeft }: Direction) =>
  votesLeft === null
    ? "Until you change it"
    : `For ${votesLeft} more ${votesLeft === 1 ? "record" : "records"}`;

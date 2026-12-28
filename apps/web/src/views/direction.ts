import type { Direction, Reading } from "@picky/contracts";

const list = (items: ReadonlyArray<string>) => items.join(", ");

/** What Picky made of the listener's words, so a misunderstanding shows at once. */
export const readingText = ({ avoid, countries, deep, search, styles, years }: Reading) => {
  const wanted = [
    list(styles),
    list(countries),
    years === null ? "" : years.from === years.to ? `${years.from}` : `${years.from}–${years.to}`,
    deep ? "less obvious records" : "",
  ].filter((part) => part !== "");
  const looking =
    wanted.length > 0
      ? `Looking for ${wanted.join(" · ")}`
      : search === ""
        ? avoid.length === 0
          ? "Nothing to look for in these words"
          : ""
        : `Searching the catalog for “${search}”`;
  const avoiding = avoid.length === 0 ? "" : `Leaving out ${list(avoid)}`;
  return [looking, avoiding].filter((part) => part !== "").join(". ");
};

/** The same in one line, for next to the listener's own words, with how long it lasts. */
export const briefText = ({ reading, votesLeft }: Direction) => {
  const { avoid, countries, deep, styles, years } = reading;
  const parts = [
    list(styles),
    list(countries),
    years === null ? "" : years.from === years.to ? `${years.from}` : `${years.from}–${years.to}`,
    deep ? "less obvious records" : "",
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

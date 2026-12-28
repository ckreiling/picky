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

export const lastingText = ({ votesLeft }: Direction) =>
  votesLeft === null
    ? "Until you change it"
    : `For ${votesLeft} more ${votesLeft === 1 ? "record" : "records"}`;

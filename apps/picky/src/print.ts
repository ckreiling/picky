import {
  catalogNumberOf,
  type Crate,
  type DigReport,
  type Direction,
  labelOf,
  type Release,
  type Taste,
} from "@picky/contracts";
import { Console, Effect, Schema } from "effect";

/** Prints a value as its contract writes it, for scripts. */
export const printJson = <S extends Schema.Constraint & { readonly EncodingServices: never }>(
  schema: S,
  value: S["Type"],
) =>
  Schema.encodeEffect(schema)(value).pipe(
    Effect.flatMap((encoded) => Console.log(JSON.stringify(encoded, null, 2))),
    Effect.orDie,
  );

const releaseIdText = ({ source }: Release) =>
  source._tag === "Fixture" ? `fixture ${source.releaseId}` : `discogs ${source.releaseId}`;

const known = (parts: ReadonlyArray<string | number | null>) =>
  parts.filter((part) => part !== null && part !== "").join(" · ");

export const describeRelease = (release: Release) =>
  [
    `${release.artist} — ${release.title}`,
    `  ${known([release.year, release.country, labelOf(release), catalogNumberOf(release)])}`,
    `  ${known([release.pressing, release.styles.join(", "), releaseIdText(release)])}`,
  ].join("\n");

export const modeNote = (mode: Crate["mode"]) =>
  mode === "fixture" ? "Fixture mode: these records are invented.\n" : "";

export const describeCrate = ({ dig, mode, remaining, sleeve, total }: Crate) => {
  if (sleeve === null) {
    if (dig.digging) return "Picky is digging. Ask again in a few seconds.";
    const problem = dig.last?.problem;
    if (problem) return `The crate is empty. ${problem}`;
    return total === 0 ? "The crate is empty." : `You have been through all ${total} records.`;
  }
  return `${modeNote(mode)}${describeRelease(sleeve.release)}\n  ${sleeve.note}\n${remaining} of ${total} left`;
};

/** What the search by meaning did for a dig, when one is set up. */
const describeMeaning = ({ meaning }: DigReport) => {
  if (meaning === null) return "";
  if (meaning.problem !== null) return `\nDiscogs stood in for the search by meaning. ${meaning.problem}`;
  return meaning.looked === 0
    ? "\nThe search by meaning brought nothing to this dig."
    : `\nBy meaning, in Pinecone: ${meaning.looked} of them, ${meaning.added} added.`;
};

export const describeDig = (report: DigReport | null, remaining: number) => {
  if (report === null) return `The crate has ${remaining} records waiting, so there was no need to dig.`;
  const problem = report.problem === null ? "" : `\n${report.problem}`;
  return `Looked at ${report.looked} releases and added ${report.added}. ${remaining} waiting.${describeMeaning(report)}${problem}`;
};

export const describeDirection = (direction: Direction | null) => {
  if (direction === null) return "No direction. Picky follows your votes.";
  const { avoid, countries, genres, moods, styles, years } = direction.reading;
  const facts = known([
    ...styles,
    ...genres,
    ...countries,
    years === null ? null : `${years.from}–${years.to}`,
    moods.length === 0 ? null : `mood, a guess: ${moods.join(", ")}`,
    avoid.length === 0 ? null : `not ${avoid.join(", ")}`,
  ]);
  const scope =
    direction.votesLeft === null ? "until you change it" : `for ${direction.votesLeft} more votes`;
  return `Direction, ${scope}: ${direction.text}${facts === "" ? "" : `\n  Read as: ${facts}`}`;
};

const describeFollows = (threads: Taste["threads"]) => {
  const names = threads.filter(({ stance }) => stance === "more").map(({ thread }) => thread.name);
  return names.length === 0 ? [] : [`Following: ${names.join(", ")}`];
};

export const describeTaste = ({ direction, liked, mode, owned, passed, threads }: Taste) =>
  [
    `${modeNote(mode)}${liked} liked, ${passed} passed, ${owned} owned`,
    describeDirection(direction),
    ...describeFollows(threads),
    ...threads.map(({ liked, passed, stance, thread }) =>
      known([
        `${thread.name} (${thread.kind})`,
        stance === "auto" ? null : `you said: ${stance}`,
        `${liked} liked, ${passed} passed`,
      ]),
    ),
  ].join("\n");

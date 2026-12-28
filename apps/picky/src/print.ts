import type { Crate, Release } from "@picky/contracts";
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
    `  ${known([release.year, release.country, release.label, release.catalogNumber])}`,
    `  ${known([release.pressing, release.styles.join(", "), releaseIdText(release)])}`,
  ].join("\n");

export const modeNote = (mode: Crate["mode"]) =>
  mode === "fixture" ? "Fixture mode: these records are invented.\n" : "";

export const describeCrate = ({ mode, remaining, sleeve, total }: Crate) => {
  if (sleeve === null) {
    return total === 0 ? "The crate is empty." : `You have been through all ${total} records.`;
  }
  return `${modeNote(mode)}${describeRelease(sleeve.release)}\n  ${sleeve.note}\n${remaining} of ${total} left`;
};

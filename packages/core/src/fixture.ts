import { albumKeyOf, type Release, ReleaseId, ReleaseNotFound, type Sleeve } from "@picky/contracts";
import { Array, Effect, Layer, Order } from "effect";

import { ReleaseCatalog } from "./ports.ts";

// Invented records for offline development, tests and CI. No artist, label or
// catalog number here refers to a real one.

interface FixtureRecord {
  readonly release: Release;
  readonly note: string;
  readonly evidence: ReadonlyArray<string>;
}

const record = (
  id: number,
  release: Omit<Release, "coverUrl" | "source">,
  note: string,
  evidence: ReadonlyArray<string>,
): FixtureRecord => ({
  release: { source: { _tag: "Fixture", releaseId: ReleaseId.make(id) }, coverUrl: null, ...release },
  note,
  evidence,
});

const records: ReadonlyArray<FixtureRecord> = [
  record(
    1,
    {
      artist: "The Lantern Quartet",
      title: "Harbour at Half Speed",
      year: 1978,
      country: "Japan",
      label: "Paper Kite",
      catalogNumber: "PK-1007",
      pressing: "LP, Album",
      genres: ["Jazz"],
      styles: ["Fusion", "Jazz-Funk"],
    },
    "A place to start: a small group, an electric piano and a rhythm section that is in no hurry.",
    ["Style: Fusion", "Style: Jazz-Funk"],
  ),
  record(
    2,
    {
      artist: "Odile Marrant",
      title: "Night Ferry Dub",
      year: 1981,
      country: "France",
      label: "Quai Neuf",
      catalogNumber: "QN 22",
      pressing: "LP, Album, Stereo",
      genres: ["Electronic", "Reggae"],
      styles: ["Dub", "Ambient"],
    },
    "Shares nothing with the last sleeve except the hour of the night. Filed under dub and ambient.",
    ["Style: Dub", "Style: Ambient"],
  ),
  record(
    3,
    {
      artist: "Cassava Street Ensemble",
      title: "Seven Ways to Cross a Market",
      year: 1974,
      country: "Nigeria",
      label: "Tall Drum",
      catalogNumber: "TDLP 009",
      pressing: "LP, Gatefold",
      genres: ["Funk / Soul"],
      styles: ["Afrobeat", "Highlife"],
    },
    "Two long sides for anyone who thinks a groove should be given time to settle.",
    ["Style: Afrobeat", "Pressing: LP, Gatefold"],
  ),
  record(
    4,
    {
      artist: "Ines Vollmer",
      title: "Glass Telephone",
      year: 1983,
      country: "Germany",
      label: "Ferner Klang",
      catalogNumber: "FK 114",
      pressing: "LP, Album",
      genres: ["Electronic"],
      styles: ["Minimal", "New Wave"],
    },
    "The odd one out in this crate, on purpose. Minimal synth from the same years as Night Ferry Dub.",
    ["Style: Minimal", "Year: 1983"],
  ),
  record(
    5,
    {
      artist: "Hollis & the Weathermen",
      title: "Barometer Blues",
      year: 1969,
      country: "US",
      label: "Copperline",
      catalogNumber: "CL-3301",
      pressing: "LP, Mono",
      genres: ["Blues", "Rock"],
      styles: ["Blues Rock", "Psychedelic Rock"],
    },
    "The oldest record here, and the only mono pressing.",
    ["Year: 1969", "Pressing: LP, Mono"],
  ),
  record(
    6,
    {
      artist: "Mirela Santos",
      title: "Quintal ao Meio-Dia",
      year: 1976,
      country: "Brazil",
      label: "Sabiá Azul",
      catalogNumber: "SA 5.012",
      pressing: "LP, Album",
      genres: ["Jazz", "Latin"],
      styles: ["Bossa Nova", "MPB"],
    },
    "A bright last sleeve, two years before the Lantern Quartet and an ocean away.",
    ["Style: Bossa Nova", "Year: 1976"],
  ),
];

/** The crate a fixture service starts with. */
export const fixtureSleeves: ReadonlyArray<Sleeve> = records.map(({ evidence, note, release }) => ({
  albumKey: albumKeyOf(release.source),
  release,
  note,
  evidence,
}));

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

const searchableWords = ({ artist, country, genres, label, styles, title, year }: Release) =>
  new Set(words([artist, title, label, country, year, ...genres, ...styles].join(" ")));

/** Searches the invented records by word overlap. Deterministic and offline. */
export const FixtureCatalog = Layer.succeed(
  ReleaseCatalog,
  ReleaseCatalog.of({
    search: (query, limit) =>
      Effect.sync(() => {
        const wanted = words(query);
        const scored = records.map(({ release }) => {
          const known = searchableWords(release);
          return { release, score: wanted.filter((word) => known.has(word)).length };
        });
        const best = Array.sortWith(
          scored.filter(({ score }) => score > 0),
          ({ score }) => -score,
          Order.Number,
        );
        return best.slice(0, limit).map(({ release }) => release);
      }),
    lookUp: (releaseId) =>
      Effect.suspend(() => {
        const found = records.find(({ release }) => release.source.releaseId === releaseId);
        return found === undefined
          ? Effect.fail(new ReleaseNotFound({ releaseId }))
          : Effect.succeed(found.release);
      }),
  }),
);

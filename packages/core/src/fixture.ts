import { albumKeyOf, type Credit, type Release, ReleaseId, ReleaseNotFound } from "@picky/contracts";
import { Array, Effect, Layer, Order } from "effect";

import { wordsToFind } from "./direction.ts";
import type { CatalogQuery } from "./plan.ts";
import { type Pick, ReleaseCatalog } from "./ports.ts";
import { wordsOf } from "./threads.ts";

// Invented records for offline development, tests and CI. No artist, label or
// catalog number here refers to a real one.

interface FixtureRecord {
  readonly release: Release;
  readonly note: string;
  readonly evidence: ReadonlyArray<string>;
}

/** Invented players. Several are on more than one record, so there are connections to find. */
const players = {
  tamaki: { artistId: 1, name: "Reiko Tamaki", role: "Drums" },
  oduya: { artistId: 2, name: "Femi Oduya", role: "Electric Bass" },
  brandt: { artistId: 3, name: "Jonas Brandt", role: "Synthesizer" },
  sousa: { artistId: 4, name: "Lia Sousa", role: "Percussion" },
  carrow: { artistId: 5, name: "Dell Carrow", role: "Tenor Saxophone" },
} as const;

const playedOn: Readonly<Record<number, ReadonlyArray<keyof typeof players>>> = {
  1: ["tamaki", "oduya"], 2: ["brandt"], 3: ["oduya", "sousa"], 4: ["brandt"], 5: ["carrow"], 6: ["sousa"],
  7: ["tamaki", "carrow"], 8: ["tamaki"], 9: ["oduya"], 10: ["brandt", "sousa"], 12: ["brandt"], 14: ["sousa"],
  16: ["carrow"], 18: ["oduya", "carrow"], 21: ["tamaki", "brandt"],
}; // prettier-ignore

/** Ids of the invented artists. A leader who also plays for others keeps the player's id. */
const leaderOf = (id: number, artist: string) => {
  const known = Object.values(players).find(({ name }) => artist.startsWith(name));
  return { artistId: known?.artistId ?? 1000 + id, name: known?.name ?? artist };
};

const creditsOf = (id: number): ReadonlyArray<Credit> =>
  (playedOn[id] ?? []).map((name) => {
    const { artistId, name: spelled, role } = players[name];
    return { artistId, name: spelled, role, tracks: null };
  });

const record = (
  id: number,
  release: Omit<Release, "coverUrl" | "credits" | "leaders" | "source" | "videos">,
  note: string,
  evidence: ReadonlyArray<string>,
): FixtureRecord => ({
  release: {
    source: { _tag: "Fixture", releaseId: ReleaseId.make(id) },
    coverUrl: null,
    // There is nothing to hear on a record that does not exist.
    videos: [],
    credits: creditsOf(id),
    leaders: [leaderOf(id, release.artist)],
    ...release,
  },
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
    "A small group, an electric piano and a rhythm section that is in no hurry.",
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
    "For the last hour of the night. Filed under dub and ambient.",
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
    "A telephone, a drum machine and a lot of empty space. Filed under minimal and new wave.",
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
    "A mono pressing from 1969. Filed under blues rock and psychedelic rock.",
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
    "For the middle of the day. Filed under bossa nova and MPB.",
    ["Style: Bossa Nova", "Year: 1976"],
  ),
];

type Row = readonly [
  artist: string,
  title: string,
  year: number,
  country: string,
  label: string,
  genre: string,
  styles: ReadonlyArray<string>,
];

/** More invented records, for digs to find. They are not in the crate at first. */
const buried: ReadonlyArray<Row> = [
  ["Kaoru Minase", "Second Platform", 1979, "Japan", "Paper Kite", "Jazz", ["Fusion", "Jazz-Funk"]],
  ["Tidewater Seven", "Low Bridge", 1977, "Japan", "Paper Kite", "Jazz", ["Fusion", "Soul-Jazz"]],
  ["Baba Lekan", "Long Road Short Shadow", 1976, "Nigeria", "Tall Drum", "Funk / Soul", ["Afrobeat", "Funk"]],
  ["Studio Quai", "Version Bleue", 1982, "France", "Quai Neuf", "Reggae", ["Dub", "Roots Reggae"]],
  ["Mount Orange", "Seventh Gate Version", 1978, "Jamaica", "Gate Seven", "Reggae", ["Dub", "Roots Reggae"]],
  ["Ferner Kreis", "Sender Ohne Namen", 1974, "Germany", "Ferner Klang", "Rock", ["Krautrock", "Space Rock"]],
  ["Oskar Lind", "Fjord Machines", 1980, "Norway", "Nattlys", "Electronic", ["Ambient", "New Age"]],
  ["Tereza Prado", "Varanda", 1973, "Brazil", "Sabiá Azul", "Latin", ["Bossa Nova", "Samba"]],
  ["Grupo Maré Alta", "Maré Alta", 1980, "Brazil", "Sabiá Azul", "Latin", ["Samba", "MPB"]],
  ["Dell Carrow Trio", "Stairwell Session", 1964, "US", "Copperline", "Jazz", ["Hard Bop", "Modal"]],
  ["Vera Nwosu", "Ground Is Warm", 1975, "Ghana", "Tall Drum", "Funk / Soul", ["Highlife", "Afrobeat"]],
  ["The Paper Lions", "Copper Kettle Theme", 1972, "UK", "Marlow Lane", "Jazz", ["Jazz-Funk", "Soundtrack"]],
  ["Aiko Terada", "City of Umbrellas", 1983, "Japan", "Harbour Line", "Pop", ["City Pop", "Fusion"]],
  ["Lumière Basse", "Chambre 12", 1981, "France", "Quai Neuf", "Electronic", ["Minimal", "Ambient"]],
  ["Marrow & Pine", "Winter Wheat", 1971, "UK", "Marlow Lane", "Folk", ["Folk", "Acoustic"]],
  ["Hisato Quartet", "Lamplighter", 1974, "Japan", "Paper Kite", "Jazz", ["Modal", "Post Bop"]],
  ["Los Faroles", "Cumbia del Puente", 1972, "Colombia", "Puente", "Latin", ["Cumbia", "Descarga"]],
  ["Nadia Kessel", "Glasshouse", 1984, "Germany", "Ferner Klang", "Electronic", ["Synth-pop", "Minimal"]],
  ["Sweet Alma Price", "Kitchen Light", 1970, "US", "Copperline", "Funk / Soul", ["Soul", "Gospel"]],
  ["Orchestre du Fleuve", "Kilomètre Zéro", 1978, "Senegal", "Fleuve", "Latin", ["Afro-Cuban", "Highlife"]],
];

const catalog: ReadonlyArray<Release> = [
  ...records.map(({ release }) => release),
  ...buried.map(
    ([artist, title, year, country, label, genre, styles], index) =>
      record(
        records.length + 1 + index,
        {
          artist,
          title,
          year,
          country,
          label,
          catalogNumber: `${label.slice(0, 2).toUpperCase()} ${100 + index}`,
          pressing: "LP, Album",
          genres: [genre],
          styles,
        },
        "",
        [],
      ).release,
  ),
];

/** The crate a fixture service starts with. Its notes were written by hand. */
export const fixturePicks: ReadonlyArray<Pick> = records.map(({ evidence, note, release }) => ({
  sleeve: { albumKey: albumKeyOf(release.source), release, note, evidence, lane: "start" },
  origin: {
    lane: "start",
    query: "",
    seeds: [],
    score: 0,
    direction: null,
    thread: null,
    own: { note, evidence },
    byMeaning: false,
    meantFor: null,
  },
}));

/** What is written by hand about an invented record now. A stored one may be from an older version. */
export const handwritten = ({ source: { releaseId } }: Release) =>
  fixturePicks.find(({ sleeve }) => sleeve.release.source.releaseId === releaseId)?.origin.own ?? null;

export const fixtureSleeves = fixturePicks.map(({ sleeve }) => sleeve);

const searchableWords = ({ artist, country, credits, genres, label, styles, title, year }: Release) =>
  new Set(
    wordsOf(
      [artist, title, label, country, year, ...genres, ...styles, ...credits.map(({ name }) => name)].join(
        " ",
      ),
    ),
  );

const fits = (release: Release, query: CatalogQuery) =>
  ((query.styles === undefined && query.genres === undefined) ||
    release.styles.some((style) => query.styles?.includes(style)) ||
    release.genres.some((genre) => query.genres?.includes(genre))) &&
  (query.country === undefined || release.country === query.country) &&
  (query.label === undefined || release.label === query.label) &&
  (query.artist === undefined || release.artist === query.artist) &&
  (query.years === undefined ||
    (release.year !== null && release.year >= query.years.from && release.year <= query.years.to)) &&
  (query.credit === undefined || release.credits.some(({ artistId }) => artistId === query.credit?.artistId));

/** Whether a query names facts. Discogs then goes by those, and by the words only without them. */
const hasFacts = ({ artist, country, credit, genres, label, styles, years }: CatalogQuery) =>
  [artist, country, credit, genres, label, styles, years].some((fact) => fact !== undefined);

/** The releases with the most words of the text, best first. Deterministic and offline. */
const rank = (releases: ReadonlyArray<Release>, text: string) => {
  const wanted = wordsToFind(text);
  return Array.sortWith(
    releases.map((release) => {
      const known = searchableWords(release);
      return { release, score: wanted.filter((word) => known.has(word)).length };
    }),
    ({ score }) => -score,
    Order.Number,
  );
};

const finds = (ranked: ReturnType<typeof rank>) => ({
  releases: ranked.map(({ release }) => release),
  byMeaning: false,
  meantFor: null,
  trouble: null,
});

/** Searches the invented records. */
export const FixtureCatalog = Layer.succeed(
  ReleaseCatalog,
  ReleaseCatalog.of({
    hasMeaning: false,
    search: (query, limit) =>
      Effect.sync(() =>
        finds(
          rank(catalog, query)
            .filter(({ score }) => score > 0)
            .slice(0, limit),
        ),
      ),
    find: (query) =>
      Effect.sync(() =>
        finds(
          rank(
            catalog.filter((release) => fits(release, query)),
            query.plain ?? query.text,
          )
            // A record without the words is no answer to them.
            .filter(
              ({ score }) =>
                hasFacts(query) || (score > 0 && score === wordsToFind(query.plain ?? query.text).length),
            )
            .slice(0, query.limit),
        ),
      ),
    lookUp: (releaseId) =>
      Effect.suspend(() => {
        const found = catalog.find(({ source }) => source.releaseId === releaseId);
        return found === undefined ? Effect.fail(new ReleaseNotFound({ releaseId })) : Effect.succeed(found);
      }),
  }),
);

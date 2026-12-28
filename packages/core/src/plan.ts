import { type AlbumKey, labelOf, type Lane, type Release, type ThreadRef } from "@picky/contracts";

import { leftToFind } from "./direction.ts";
import { describeMoods, stylesFor } from "./mood.ts";
import type { Judged, Judgement, Listener } from "./taste.ts";
import {
  decadeOf,
  isMajorLabel,
  peopleOf,
  type Person,
  placeOf,
  playerIdOf,
  stylesOf,
  weightOf,
} from "./threads.ts";

interface Years {
  readonly from: number;
  readonly to: number;
}

/** What to ask a catalog for. Every field narrows the search. */
export interface CatalogQuery {
  /** Plain words, for a search by meaning. */
  readonly text: string;
  /** What to look for instead where only the very words can be found. */
  readonly plain?: string;
  /** Any of these styles, or any of these genres. A search takes one kind or the other. */
  readonly styles?: ReadonlyArray<string>;
  readonly genres?: ReadonlyArray<string>;
  readonly country?: string;
  readonly years?: Years;
  readonly label?: string;
  readonly artist?: string;
  /** Someone who has to be credited. A catalog may match by name, so check the credits. */
  readonly credit?: { readonly artistId: number; readonly name: string };
  /** `wanted` starts with what collectors look for most. `deep` goes past that. */
  readonly depth: "deep" | "wanted";
  /** A search by meaning may go past the facts, which then only describe what is meant. */
  readonly loose?: boolean;
  /** Skips this many pages of results, so another dig does not see the same ones. */
  readonly page?: number;
  readonly limit: number;
}

/** One line of digging: where to look, and why there. */
export interface SearchPath {
  readonly lane: Lane;
  readonly query: CatalogQuery;
  /** The liked record that suggested it. */
  readonly seed?: Judged;
  /** The thread the listener asked to follow or explore. */
  readonly thread?: ThreadRef;
  /** It looks for what the listener's direction says. */
  readonly isDirection?: boolean;
  /** It takes the direction for the name of something, so only a record with that name counts. */
  readonly isName?: boolean;
  /** It looks for a mood. Only the closest finds count, because everything is a little like everything. */
  readonly isMood?: boolean;
}

/** Where a pick came from. Kept with it, so a pick can be explained and taken back later. */
export interface Origin {
  readonly lane: Lane;
  readonly query: string;
  /** The liked albums its note relies on. Without them the pick no longer makes sense. */
  readonly seeds: ReadonlyArray<AlbumKey>;
  readonly score: number;
  /** The words the listener steered with when it was found. */
  readonly direction: string | null;
  /** The thread the listener asked to follow or explore when it was found. */
  readonly thread: ThreadRef | null;
  /** A note that Picky's rules did not write, such as the agent's. */
  readonly own: { readonly note: string; readonly evidence: ReadonlyArray<string> } | null;
  /** Whether a search by meaning found it, not one by facts. */
  readonly byMeaning: boolean;
  /** The direction for whose mood a search by meaning came close to it, whatever found it first. */
  readonly meantFor: string | null;
}

const SCENES: ReadonlyArray<{ readonly style: string; readonly country?: string; readonly years: Years }> = [
  { style: "Fusion", country: "Japan", years: { from: 1975, to: 1984 } },
  { style: "Krautrock", country: "Germany", years: { from: 1970, to: 1977 } },
  { style: "Samba", country: "Brazil", years: { from: 1968, to: 1980 } },
  { style: "Dub", country: "Jamaica", years: { from: 1974, to: 1982 } },
  { style: "Minimal", years: { from: 1976, to: 1988 } },
  { style: "Soul", country: "US", years: { from: 1968, to: 1976 } },
  { style: "Highlife", years: { from: 1970, to: 1985 } },
  { style: "Modal", years: { from: 1959, to: 1975 } },
  { style: "City Pop", country: "Japan", years: { from: 1978, to: 1988 } },
  { style: "Soundtrack", country: "Italy", years: { from: 1966, to: 1978 } },
  { style: "Bossa Nova", country: "Brazil", years: { from: 1960, to: 1975 } },
  { style: "New Age", country: "US", years: { from: 1978, to: 1990 } },
  { style: "Post-Punk", country: "UK", years: { from: 1979, to: 1984 } },
  { style: "Afrobeat", country: "Nigeria", years: { from: 1970, to: 1982 } },
  { style: "Free Jazz", country: "France", years: { from: 1968, to: 1978 } },
  { style: "Boogie", country: "US", years: { from: 1979, to: 1985 } },
  { style: "Cumbia", country: "Colombia", years: { from: 1965, to: 1985 } },
  { style: "Folk", country: "UK", years: { from: 1967, to: 1976 } },
  { style: "Latin Jazz", country: "US", years: { from: 1960, to: 1978 } },
  { style: "Ambient", years: { from: 1978, to: 1992 } },
  { style: "Italo-Disco", country: "Italy", years: { from: 1981, to: 1987 } },
  { style: "Prog Rock", country: "Italy", years: { from: 1971, to: 1977 } },
  { style: "Zouk", country: "France", years: { from: 1979, to: 1990 } },
  { style: "Downtempo", years: { from: 1994, to: 2004 } },
];

const ELSEWHERE = ["Japan", "Brazil", "France", "Italy", "UK", "US", "Germany"];

/** How many entries to look at on each path. Several are usually pressings of one album. */
const WIDTH = 24;
/** The same for a direction. A longer page costs no more, and leaves more to choose from. */
const WIDE = 50;
/** By meaning, singles and pressings of one album crowd the top. */
const WIDEST = 100;
const COLD_PATHS = 6;
/** How many followed threads one dig searches for. */
const MOST_FOLLOWED = 3;
/** How many styles it explores. They take turns too. */
const MOST_EXPLORED = 2;

/** The entry at a place that moves with each dig, so digs differ but can be repeated in a test. */
const rotate = <A>(values: ReadonlyArray<A>, by: number): ReadonlyArray<A> =>
  values.length === 0 ? [] : [...values.slice(by % values.length), ...values.slice(0, by % values.length)];

const describe = (parts: ReadonlyArray<string | null | undefined>) =>
  parts.filter((part) => part !== undefined && part !== null && part !== "").join(" ");

const around = (release: Release): Pick<CatalogQuery, "years"> =>
  release.year === null ? {} : { years: { from: release.year - 5, to: release.year + 5 } };

const inCountry = (country: string | null | undefined): Pick<CatalogQuery, "country"> =>
  country === null || country === undefined ? {} : { country };

const scenePath = (
  scene: (typeof SCENES)[number],
  lane: Lane,
  depth: CatalogQuery["depth"],
  page: number,
): SearchPath => ({
  lane,
  query: {
    text: describe([scene.style, scene.country]),
    styles: [scene.style],
    ...inCountry(scene.country),
    years: scene.years,
    depth,
    page,
    limit: WIDTH,
  },
});

/** The records whose taste to follow: the newest like, then others by different artists. */
const seedsOf = ({ digs, votes }: Listener, count: number): ReadonlyArray<Judged> => {
  const likes = votes.filter(({ verdict }) => verdict === "like");
  const [latest, ...older] = likes;
  if (latest === undefined) return [];
  const artists = new Set<string>();
  return [latest, ...rotate(older, digs)]
    .filter(({ release: { artist } }) => !artists.has(artist) && artists.add(artist))
    .slice(0, count);
};

const followPath = (thread: ThreadRef, listener: Listener): SearchPath => {
  const page = listener.digs % 2;
  const query = { text: thread.name, page, limit: WIDTH } as const;
  switch (thread.kind) {
    case "player": {
      const artistId = playerIdOf(thread);
      return {
        lane: "asked",
        thread,
        query: {
          ...query,
          depth: "wanted",
          ...(artistId !== undefined && { credit: { artistId, name: thread.name } }),
        },
      };
    }
    case "artist":
      return { lane: "asked", thread, query: { ...query, depth: "wanted", artist: thread.name } };
    case "label":
      return { lane: "asked", thread, query: { ...query, depth: "wanted", label: thread.name } };
    case "place":
      return { lane: "asked", thread, query: { ...query, depth: "wanted", ...placeOf(thread) } };
    case "style":
      return { lane: "asked", thread, query: { ...query, depth: "wanted", styles: [thread.name] } };
  }
};

/** How many of the most telling musicians take turns. */
const TELLING = 12;

/** How much a musician says about what the listener likes. */
const telling = ({ likes, person: { credit } }: { readonly likes: number; readonly person: Person }) =>
  likes * 4 + (credit === null ? 2.5 : weightOf(credit));

/**
 * Musicians on liked records, to look for on someone else's. Those on several
 * likes come first, then those who shape a record more than a section does.
 */
const playerPaths = ({ digs, votes }: Listener, count: number): ReadonlyArray<SearchPath> => {
  const known = new Map<number, { readonly seed: Judged; readonly person: Person; likes: number }>();
  for (const seed of votes.filter(({ verdict }) => verdict === "like")) {
    for (const person of peopleOf(seed.release)) {
      const entry = known.get(person.artistId);
      if (entry === undefined) known.set(person.artistId, { seed, person, likes: 1 });
      else entry.likes += 1;
    }
  }
  const all = [...known.values()].toSorted((a, b) => telling(b) - telling(a)).slice(0, TELLING);
  const queue = rotate(all, digs * count);
  const [first] = queue;
  // The second one comes from another like when there is one, so a dig follows two stories.
  const others = queue
    .slice(1)
    .toSorted((a, b) => Number(a.seed === first?.seed) - Number(b.seed === first?.seed));
  return (first === undefined ? [] : [first, ...others])
    .slice(0, count)
    .map(({ person, seed }): SearchPath => {
      const [style] = stylesOf(seed.release);
      return {
        lane: "close",
        seed,
        query: {
          text: describe([person.name, style]),
          credit: { artistId: person.artistId, name: person.name },
          // A common name matches many people. The style keeps it to the likely ones.
          ...(style !== undefined && { styles: [style] }),
          depth: "wanted",
          limit: WIDTH,
        },
      };
    });
};

/** Records whose whole description is like a liked one's, however they are tagged. */
const kindredPath = (seed: Judged, digs: number): SearchPath => {
  const { release } = seed;
  const styles = stylesOf(release).slice(0, 3);
  const decade = release.year === null ? null : `${decadeOf(release.year)}s`;
  return {
    lane: "close",
    seed,
    query: {
      text: describe([styles.join(", "), release.country, decade, labelOf(release)]),
      ...(styles.length > 0 && { styles }),
      ...inCountry(release.country),
      ...around(release),
      depth: "deep",
      loose: true,
      page: digs % 3,
      limit: WIDTH,
    },
  };
};

const describeSought = (moods: ReadonlyArray<string>, words: string) =>
  [describeMoods(moods), words].filter((part) => part !== "").join(", ");

const directionPaths = ({ digs, direction }: Listener): ReadonlyArray<SearchPath> => {
  if (direction === null) return [];
  const { countries, deep, genres, moods, search, styles, years } = direction.reading;
  if (search === "") return [];
  const asked = { lane: "asked", isDirection: true } as const;
  const when = years === null ? {} : { years };
  const hasFacts = [...styles, ...genres, ...countries].length > 0 || years !== null;
  const places = (countries.length === 0 ? [undefined] : countries).slice(0, 2);
  /** What is neither a fact nor a mood, such as "piano". Only a search for the words can answer it. */
  const words = leftToFind(search).join(" ");
  // With only a mood to go by, the search starts from the styles that lean towards it.
  const leaning = hasFacts || moods.length === 0 || words !== "" ? [] : rotate(stylesFor(moods), digs);
  const isInWords = !hasFacts && moods.length > 0 && words !== "";
  // The wide search starts with one of what was asked for, and the others with the next, so that
  // one dig looks for more than one half of "dub, jazz". Discogs takes one style or genre at a time.
  const turn = rotate(
    [...[...styles, ...leaning].map((style) => ({ style })), ...genres.map((genre) => ({ genre }))],
    digs,
  );
  const wide: Pick<CatalogQuery, "genres" | "styles"> =
    turn[0] === undefined
      ? {}
      : "genre" in turn[0]
        ? { genres: turn.flatMap((sort) => ("genre" in sort ? [sort.genre] : [])) }
        : { styles: turn.flatMap((sort) => ("style" in sort ? [sort.style] : [])) };
  const sorts = turn.map((sort): Pick<CatalogQuery, "genres" | "styles"> =>
    "genre" in sort ? { genres: [sort.genre] } : { styles: [sort.style] },
  );
  const byFacts = (country: string | undefined, index: number): SearchPath => ({
    ...asked,
    query: {
      text: isInWords ? words : search,
      ...when,
      ...rotate(sorts, index + 1)[0],
      ...inCountry(country),
      depth: deep ? "deep" : "wanted",
      page: digs % 2,
      limit: WIDE,
    },
  });
  return [
    // As a name. "Copper Kettle Theme" has a style in it, but it is a title.
    ...(words !== ""
      ? [{ ...asked, isName: true, query: { text: search, depth: "wanted", limit: WIDTH } } as const]
      : []),
    // By meaning, held to the facts it named. The facts take care of themselves, so the words are for the mood.
    ...places.map((country): SearchPath => ({
      ...asked,
      ...(moods.length > 0 && { isMood: true }),
      query: {
        text: moods.length > 0 ? describeSought(moods, words) : search,
        ...(words !== "" && moods.length > 0 && { plain: words }),
        ...when,
        ...wide,
        ...inCountry(country),
        depth: "deep",
        limit: WIDEST,
      },
    })),
    // By the same facts, starting from what collectors want.
    // Looking deeper is what the search above does already, unless there is another kind to look for.
    ...((deep ? hasFacts && turn.length > 1 : hasFacts || leaning.length > 0 || isInWords)
      ? places.map(byFacts)
      : []),
  ];
};

/**
 * Chooses several places to look, not one blend of everything. In order: what
 * the listener asked for, what is close to their likes, one step aside, and one
 * that nothing points at. `owed` are the threads that were followed since the
 * last dig. Each of them gets its place, however many there are.
 */
export const planDig = (
  listener: Listener,
  { stanceOf }: Judgement,
  owed: ReadonlySet<string> = new Set(),
): ReadonlyArray<SearchPath> => {
  const { digs, direction, stances } = listener;
  // "Deeper cuts" can stand alone. Then it changes how every path looks, not where.
  const deep = direction?.reading.deep === true;
  const asked = directionPaths(listener);
  // The newest is always searched for. The others take turns, so none is followed in name only.
  const [newest, ...others] = stances.filter(({ stance }) => stance === "more");
  const fresh = others.filter(({ thread }) => owed.has(thread.id));
  const older = others.filter(({ thread }) => !owed.has(thread.id));
  const followed = (
    newest === undefined ? [] : [newest, ...fresh, ...rotate(older, digs * (MOST_FOLLOWED - 1))]
  )
    .slice(0, Math.max(MOST_FOLLOWED, fresh.length + 1))
    .map(({ thread }) => followPath(thread, listener));
  const explored = rotate(
    stances.filter(({ stance, thread }) => stance === "explore" && thread.kind === "style"),
    digs * MOST_EXPLORED,
  )
    .slice(0, MOST_EXPLORED)
    .map(({ thread }, index): SearchPath => {
      const country = rotate(ELSEWHERE, digs + index)[0];
      return {
        lane: "side-step",
        thread,
        query: {
          text: describe([thread.name, country]),
          styles: [thread.name],
          ...inCountry(country),
          depth: "wanted",
          limit: WIDTH,
        },
      };
    });

  const seeds = seedsOf(listener, asked.length > 0 ? 1 : 3);
  const close = seeds.map((seed, index): SearchPath => {
    const { release } = seed;
    const styles = stylesOf(release).slice(0, 2);
    // Every other path looks past the well-known records.
    const depth = deep || (digs + index) % 2 === 1 ? "deep" : "wanted";
    return {
      lane: "close",
      seed,
      query: {
        text: describe([...styles, release.country, labelOf(release)]),
        ...(styles.length > 0 && { styles: depth === "wanted" ? styles.slice(0, 1) : styles }),
        ...inCountry(release.country),
        ...around(release),
        depth,
        page: Math.floor(digs / 2) % 3,
        limit: WIDTH,
      },
    };
  });
  const kindred = rotate(seeds, digs)
    .slice(0, 1)
    .map((seed) => kindredPath(seed, digs));
  // A big label has everything, so being on it is no reason to look there.
  const label = seeds
    .flatMap((seed) => {
      const name = labelOf(seed.release);
      return name === null || isMajorLabel(name) ? [] : [{ name, seed }];
    })
    .slice(0, asked.length > 0 ? 0 : 1)
    .map(({ name, seed }): SearchPath => {
      const styles = stylesOf(seed.release).slice(0, 1);
      return {
        lane: "close",
        seed,
        query: {
          text: describe([name, ...styles]),
          label: name,
          ...(styles.length > 0 && { styles }),
          depth: "wanted",
          limit: WIDTH,
        },
      };
    });
  const players = playerPaths(listener, asked.length > 0 ? 1 : 2);

  const aside = rotate(seeds, digs)
    .slice(0, 1)
    .flatMap((seed): ReadonlyArray<SearchPath> => {
      const [style] = rotate(stylesOf(seed.release), digs + 1);
      const country = rotate(
        ELSEWHERE.filter((place) => place !== seed.release.country),
        digs,
      )[0];
      if (style === undefined || country === undefined) return [];
      return [
        {
          lane: "side-step",
          seed,
          query: {
            text: describe([style, country]),
            styles: [style],
            ...inCountry(country),
            depth: "wanted",
            limit: WIDTH,
          },
        },
      ];
    });

  const heard = new Set(
    listener.votes.flatMap(({ release, verdict }) => (verdict === "like" ? stylesOf(release) : [])),
  );
  const unheard = SCENES.filter(({ style }) => {
    const stance = stanceOf({ id: `style:${style.toLowerCase()}`, kind: "style", name: style });
    return !heard.has(style) && stance !== "less" && stance !== "pause";
  });
  const known = asked.length + followed.length + explored.length + close.length > 0;
  const page = Math.floor(digs / Math.max(1, SCENES.length));
  const scenes = rotate(unheard, known ? digs : digs * COLD_PATHS)
    .slice(0, known ? 1 : COLD_PATHS)
    .map((scene) => scenePath(scene, known ? "wildcard" : "start", deep ? "deep" : "wanted", page));

  return [
    ...asked,
    ...followed,
    ...players,
    ...label,
    ...kindred,
    ...explored,
    ...close,
    ...(explored.length > 0 ? [] : aside),
    ...scenes,
  ];
};

/** The words Picky shows for a search. */
export const describeQuery = ({
  artist,
  country,
  credit,
  genres = [],
  label,
  plain,
  styles = [],
  text,
  years,
}: CatalogQuery) => {
  const facts = [
    credit && `credit: ${credit.name}`,
    artist && `artist: ${artist}`,
    label && `label: ${label}`,
    // Discogs takes only one of each.
    styles[0],
    genres[0],
    country,
    years &&
      (years.from === years.to
        ? `${years.from}`
        : decadeOf(years.from) === years.from && years.to === years.from + 9
          ? `${years.from}s`
          : `${years.from}–${years.to}`),
  ].filter((fact) => fact !== undefined && fact !== "");
  return facts.length === 0 ? (plain ?? text) : facts.join(", ");
};

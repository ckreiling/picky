import {
  type AlbumKey,
  CRATE_VOTES,
  labelOf,
  type Lane,
  type Match,
  type Release,
  shortName,
  type ThreadRef,
} from "@picky/contracts";

import { leftToFind } from "./direction.ts";
import type { Origin } from "./plan.ts";
import type { Judged, Judgement, Listener } from "./taste.ts";
import {
  instrumentOf,
  isMajorLabel,
  isSameArtist,
  isSameLabel,
  isVarious,
  peopleOf,
  type Named,
  type Person,
  personOn,
  playerIdOf,
  playersOf,
  sharedLeaders,
  stylesOf,
  weightOf,
} from "./threads.ts";

// Notes are written from facts, by rules. A note never says how a record
// sounds, because nothing here has heard it, and it only names a connection
// that is in the credits, the label or the styles of both records.
//
// A note says what is true now, not what was true when the record was found. A
// record from the first dig that fits a new direction says so, and says
// something else again once the direction is cleared.

export interface Note {
  readonly note: string;
  readonly evidence: ReadonlyArray<string>;
  readonly lane: Lane;
  /** The liked albums the note relies on. */
  readonly seeds: ReadonlyArray<AlbumKey>;
  /** What the note is about, so that two in a row can be about different things. */
  readonly about: string;
  /** How much the reason is worth in the order of the crate. */
  readonly weight: number;
}

/** What the note of a record is about that was found for a request the listener no longer makes. */
export const STALE = "earlier";

/** What is known about how a record was found. */
export type Found = Omit<Origin, "score">;

/** How often each thing was named by the notes before this one. */
export type Told = ReadonlyMap<string, number>;

const list = (words: ReadonlyArray<string>) =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** Picks one of several ways to say something. The same record always gets the same one. */
const choose = (release: Release, ways: readonly [string, ...ReadonlyArray<string>]) =>
  ways[release.source.releaseId % ways.length] ?? ways[0];

const titleOf = ({ title }: Release) => shortName(title);
const artistOf = ({ artist }: Release) => shortName(artist);

const filedUnder = (release: Release) => {
  const styles = stylesOf(release).slice(0, 3);
  return styles.length === 0 ? "" : `filed under ${list(styles)}`;
};

const placeName = (country: string) =>
  /^(?:USA?|UK|USSR|Netherlands|Philippines)\b/.test(country) ? `the ${country}` : country;

/** Discogs has the place a record was released for, which is not always where it was made. */
const releasedIn = (country: string) => (country === "Worldwide" ? "worldwide" : `in ${placeName(country)}`);

const edition = ({ country, year }: Release) => {
  if (country === null) return year === null ? "" : `${year} release`;
  const from = country === "Worldwide" ? "worldwide release" : `release from ${placeName(country)}`;
  return year === null ? from : `${year} ${from}`;
};

const capital = (text: string) => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;

const sentence = (...parts: ReadonlyArray<string>) => {
  const text = parts.filter((part) => part !== "").join(", ");
  return text === "" ? "" : `${capital(text)}.`;
};

const join = (...sentences: ReadonlyArray<string>) => sentences.filter((text) => text !== "").join(" ");

/** What to call a record that has no artist on its cover. */
const unnamed = ({ artist }: Release) =>
  /^various/i.test(artist) ? "a compilation" : "a record without a named artist";

const by = (release: Release) => (isVarious(release) ? unnamed(release) : `a record by ${artistOf(release)}`);

const quote = (text: string) => `“${text.length > 80 ? `${text.slice(0, 77).trimEnd()}…` : text}”`;

/** The instrument, or nothing for roles that only say that someone is there. */
const plays = ({ credit }: Person) => {
  const instrument = credit === null ? "" : instrumentOf(credit);
  return /^(?:featuring|performer|soloist)\b/.test(instrument) ? "" : instrument;
};

const withInstrument = (person: Person) => {
  const instrument = plays(person);
  return instrument === "" ? person.name : `${person.name} (${instrument})`;
};

const onTracks = ({ credit }: Person) => (credit?.tracks ? ` on ${credit.tracks}` : "");

/** What the credits say someone does on this record. */
const roleHere = (person: Person, release: Release) => {
  if (person.leads) return `This one has ${person.name}’s name on the cover.`;
  const instrument = plays(person);
  const what = instrument === "" ? "is credited" : `is credited with ${instrument}`;
  return `Here ${person.name} ${what}${onTracks(person)}, on ${by(release)}.`;
};

const creditFact = (person: Person) =>
  person.credit === null
    ? `${person.name}: the artist on the cover`
    : `${person.name}: ${person.credit.role}${onTracks(person)}`;

/** The players who shape a record most, by name. Something to go on when nothing connects it to a like. */
const whoPlays = (release: Release) => {
  const named = playersOf(release)
    .filter((credit) => weightOf(credit) >= 2)
    .toSorted((a, b) => weightOf(b) - weightOf(a))
    .slice(0, 2)
    .map((credit) => withInstrument({ artistId: credit.artistId, name: credit.name, leads: false, credit }));
  return named.length === 0 ? "" : `${list(named)} ${named.length === 1 ? "is" : "are"} in the credits.`;
};

const NUMBERS = ["", "", "Two", "Three", "Four", "Five", "Six"];

/** Something a record shares with what the listener liked. */
interface Tie {
  readonly kind: "artist" | "label" | "people" | "styles";
  readonly about: string;
  readonly strength: number;
  /** The connection itself, without what else there is to say about the record. */
  readonly text: string;
  readonly rest: string;
  readonly evidence: ReadonlyArray<string>;
  readonly seeds: ReadonlyArray<AlbumKey>;
}

const likedFact = ({ release }: Judged) => `You liked ${release.title} by ${release.artist}`;

const several = (likes: ReadonlyArray<Judged>) => {
  const titles = likes.slice(0, 2).map(({ release }) => titleOf(release));
  return `${likes.length} records you liked, ${list(titles)}${likes.length > 2 ? " among them" : ""}`;
};

/** One more by a liked artist is true, but it is the least of discoveries. */
const SAME_ARTIST = 2.4;

/** People who are on this record and on a liked one by someone else. */
const tiesByPeople = (release: Release, likes: ReadonlyArray<Judged>): ReadonlyArray<Tie> => {
  const links = peopleOf(release).flatMap((here) => {
    const there = likes.flatMap((liked) => {
      const person = personOn(liked.release, here.artistId);
      return person === undefined ? [] : [{ liked, person }];
    });
    const [latest] = there;
    return latest === undefined ? [] : [{ here, there, latest }];
  });
  const weight = ({ here, latest }: (typeof links)[number]) =>
    Math.max(...[here, latest.person].map(({ credit }) => (credit === null ? 3 : weightOf(credit))));
  return links.map((link): Tie => {
    const { here, latest, there } = link;
    // Others who made the same step, from the same liked record.
    const company = links
      .filter(
        (other) => other.latest.liked === latest.liked && !other.here.leads && !other.latest.person.leads,
      )
      .toSorted((a, b) => weight(b) - weight(a));
    // Someone's own record and one by a band called after them.
    const isOwn = here.leads && latest.person.leads;
    const isGroup = company.length > 1 && there.length === 1 && company[0] === link;
    const seedTitle = titleOf(latest.liked.release);
    const intro =
      there.length > 1
        ? `${here.name} is on ${several(there.map(({ liked }) => liked))}.`
        : latest.person.leads
          ? `${here.name} made ${seedTitle}, which you liked.`
          : `${withInstrument(latest.person)} is on ${seedTitle}, which you liked.`;
    const names = company.slice(0, 3).map((other) => withInstrument(other.here));
    const shown = isGroup ? company.slice(0, 4) : [link];
    return {
      kind: isOwn ? "artist" : "people",
      about: `person:${here.artistId}`,
      strength: isOwn
        ? SAME_ARTIST
        : // A string section is on hundreds of records, so it says little.
          (weight(link) < 1 ? 2.5 : 6 + weight(link) * 0.3) +
          Math.min(there.length - 1, 3) * 1.5 +
          (isGroup ? Math.min(company.length - 1, 3) * 0.5 : 0),
      text: isGroup
        ? `${NUMBERS[company.length] ?? company.length} players from ${seedTitle}, which you liked, are here too: ${list(names)}${
            company.length > 3 ? " among them" : ""
          }. This time ${isVarious(release) ? `on ${unnamed(release)}` : `with ${artistOf(release)}`}.`
        : `${intro} ${roleHere(here, release)}`,
      rest: "",
      evidence: [
        ...there.slice(0, 3).map(({ liked }) => likedFact(liked)),
        ...shown.flatMap((other) => [
          `There, ${creditFact(other.latest.person)}`,
          `Here, ${creditFact(other.here)}`,
        ]),
      ],
      seeds: there.map(({ liked }) => liked.albumKey),
    };
  });
};

const tieByLabel = (release: Release, likes: ReadonlyArray<Judged>): ReadonlyArray<Tie> => {
  const label = labelOf(release);
  if (label === null) return [];
  const same = likes.filter((liked) => isSameLabel(liked.release, release));
  const [latest] = same;
  if (latest === undefined) return [];
  const text =
    same.length > 1
      ? `${label} put out ${several(same)}.`
      : `${label} put out ${titleOf(latest.release)} by ${artistOf(latest.release)}, which you liked.`;
  return [
    {
      kind: "label",
      about: `label:${label.toLowerCase()}`,
      strength: (isMajorLabel(label) ? 1.2 : 4) + Math.min(same.length - 1, 3) * 0.5,
      text: `${text} This is ${isVarious(release) ? unnamed(release) : `one by ${artistOf(release)}`} on the same label.`,
      rest: whoPlays(release),
      evidence: [...same.slice(0, 3).map(likedFact), `Same label: ${label}`],
      seeds: same.map(({ albumKey }) => albumKey),
    },
  ];
};

/** How far apart two releases are, such as "2 years later". */
const apart = (release: Release, liked: Release) => {
  if (release.year === null || liked.year === null) return "";
  const gap = release.year - liked.year;
  if (gap === 0) return "the same year";
  return `${Math.abs(gap)} ${Math.abs(gap) === 1 ? "year" : "years"} ${gap > 0 ? "later" : "earlier"}`;
};

const tieByArtist = (release: Release, liked: Judged): Tie => {
  const gap = apart(release, liked.release);
  // Two may lead a record together. Only the one who is on both connects them.
  const { others, shared } = sharedLeaders(release, liked.release);
  const isJoint = others.length > 0 && shared.length > 0;
  const who = isJoint ? list(shared) : artistOf(release);
  return {
    kind: "artist",
    about: `artist:${artistOf(release).toLowerCase()}`,
    strength: SAME_ARTIST,
    text: `You liked ${titleOf(liked.release)}. This is another one by ${who}${
      isJoint ? `, here with ${list(others.map(({ name }) => name))}` : ""
    }${gap === "" ? "" : `, released ${gap}`}.`,
    rest: join(sentence(filedUnder(release)), whoPlays(release)),
    evidence: [likedFact(liked), `Same artist: ${isJoint ? list(shared) : release.artist}`],
    seeds: [liked.albumKey],
  };
};

const tieByStyles = (
  release: Release,
  liked: Judged,
  /** How many liked records have each style. */
  runs: ReadonlyMap<string, number>,
): ReadonlyArray<Tie> => {
  const styles = stylesOf(release).filter((style) => stylesOf(liked.release).includes(style));
  const [style] = styles;
  if (style === undefined) return [];
  const { country } = release;
  const isSameCountry = country !== null && country === liked.release.country;
  const gap = apart(release, liked.release);
  const others = stylesOf(release)
    .filter((other) => !styles.includes(other))
    .slice(0, 2);
  const run = runs.get(style) ?? 0;
  const place =
    country === null
      ? gap === "" ? "" : `was released ${gap}`
      : `${isSameCountry ? "was also released" : "was released"} ${releasedIn(country)}${gap === "" ? "" : ` ${gap}`}`; // prettier-ignore
  const clauses = [
    `shares ${list(styles.slice(0, 2))}`,
    place,
    others.length === 0 ? "" : `is also filed under ${list(others)}`,
  ].filter((clause) => clause !== "");
  const title = titleOf(liked.release);
  return [
    {
      kind: "styles",
      about: `album:${liked.albumKey}`,
      strength:
        1 +
        Math.min(styles.length, 3) * 0.6 +
        (isSameCountry ? 0.5 : 0) +
        (release.year !== null && Math.abs(release.year - (liked.release.year ?? 0)) <= 3 ? 0.3 : 0),
      text: `${
        run > 2 ? `${style} is on ${run} records you liked, ${title} among them.` : `You liked ${title}.`
      } This one ${list(clauses)}.`,
      rest: whoPlays(release),
      evidence: [
        likedFact(liked),
        `Shared styles: ${styles.join(", ")}`,
        ...(isSameCountry && country !== null ? [`Both released ${releasedIn(country)}`] : []),
      ],
      seeds: [liked.albumKey],
    },
  ];
};

/** How much less a reason is worth each time it was just given. */
const TIRED = 0.5;

/** The best true connection to a like. Musicians say the most, and what was just said says less. */
const bestTie = (release: Release, { votes }: Listener, told: Told): Tie | undefined => {
  const likes = votes.filter(({ verdict }) => verdict === "like");
  const others = likes.filter((liked) => !isSameArtist(release, liked.release));
  const runs = new Map<string, number>();
  for (const liked of likes) {
    for (const style of new Set(stylesOf(liked.release))) runs.set(style, (runs.get(style) ?? 0) + 1);
  }
  const worth = ({ about, strength }: Tie) => strength - (told.get(about) ?? 0) * TIRED;
  return (
    [
      ...tiesByPeople(release, others),
      ...tieByLabel(release, others),
      ...likes
        .filter((liked) => isSameArtist(release, liked.release))
        .slice(0, 1)
        .map((liked) => tieByArtist(release, liked)),
      ...others.flatMap((liked) => tieByStyles(release, liked, runs)),
    ]
      // The votes are newest first, and sorting keeps that order for equal worth.
      .toSorted((a, b) => worth(b) - worth(a))[0]
  );
};

type Body = Omit<Note, "lane">;

const plain = (about: string, note: string, evidence: ReadonlyArray<string>): Body => ({
  about,
  note,
  evidence,
  seeds: [],
  weight: 0,
});

const fromTie = (tie: Tie, before = ""): Body => ({
  note: join(before, tie.text, tie.rest),
  evidence: tie.evidence,
  seeds: tie.seeds,
  about: tie.about,
  weight: tie.kind === "people" ? 1.5 : tie.kind === "label" ? 0.6 : 0,
});

/** From this strength on, a tie is about these two records and not about a style they share. */
const SPEAKS = 4;

/** Adds what connects the record to a like, or who plays on it, to a reason that comes first. */
const enrich = (body: Body, release: Release, tie: Tie | undefined): Body =>
  tie !== undefined && tie.strength >= SPEAKS
    ? {
        ...body,
        note: join(body.note, tie.text),
        evidence: [...body.evidence, ...tie.evidence],
        seeds: tie.seeds,
        weight: body.weight + fromTie(tie).weight,
      }
    : { ...body, note: join(body.note, whoPlays(release)) };

const onLabel = (release: Release) => {
  const label = labelOf(release);
  return label === null ? "" : ` on ${label}`;
};

/** What there is to say about a mood. It is never a fact, and the note says so. */
const moodText = ({ guesses, unheard }: Match) =>
  join(
    guesses.length === 0 ? "" : `The mood is a guess: ${guesses.join(", ")}.`,
    unheard.length === 0 ? "" : `Nothing in the catalog says ${list(unheard)}.`,
  );

/**
 * Why a record answers the direction, in the facts that match it. The first
 * one repeats what was asked. After that the listener knows, so what is
 * special about the record goes first and the answer is short.
 */
const answersDirection = (
  release: Release,
  { direction }: Listener,
  match: Match,
  followed: Body | undefined,
  tie: Tie | undefined,
): Body => {
  const { countries = [], genres = [], styles = [], years = null } = direction?.reading ?? {};
  const text = direction?.text ?? "";
  const wanted = stylesOf(release).filter((style) => styles.includes(style));
  const matched = wanted.length > 0 ? wanted : release.genres.filter((genre) => genres.includes(genre));
  const { facts, guesses } = match;
  const mood = moodText(match);
  const others = stylesOf(release)
    .filter((style) => !matched.includes(style))
    .slice(0, 2);
  const [what, also] = matched.length > 0 ? [matched, others] : [others, []];
  const where = release.country === null ? "" : ` ${releasedIn(release.country)}`;
  const when = release.year === null ? "" : ` in ${release.year}`;
  const evidence = [
    `Your direction: ${text}`,
    `Matches: ${facts.join(", ")}`,
    ...guesses.map((guess) => `A guess at the mood: ${guess}`),
  ];
  // One vote may have gone to a record that was on top before the listener asked.
  if ((direction?.votesLeft ?? 0) >= CRATE_VOTES - 1) {
    const full = join(
      `You asked for ${quote(text)}.`,
      sentence(
        `this is ${what.length === 0 ? "a record" : list(what)}`,
        where + when + onLabel(release) === "" ? "" : `released${where}${when}${onLabel(release)}`,
        also.length === 0 ? "" : `also filed under ${list(also)}`,
      ),
      mood,
    );
    return enrich(plain("direction", full, evidence), release, tie);
  }
  const place = release.country !== null && countries.includes(release.country) ? release.country : null;
  const isDated = years !== null && release.year !== null;
  const answer = `${matched.length === 0 ? "a record" : list(matched.slice(0, 3))}${
    place === null && !isDated ? "" : " released"
  }${place === null ? "" : ` ${releasedIn(place)}`}${isDated ? ` in ${release.year}` : ""}`;
  const filed = also.length > 0 || matched.length > 0 ? also : others;
  const details = sentence(
    years === null && release.year !== null
      ? `a ${release.year} release${onLabel(release)}`
      : onLabel(release).trim(),
    filed.length === 0 ? "" : `${matched.length === 0 ? "" : "also "}filed under ${list(filed)}`,
  );
  const special = followed ?? (tie !== undefined && tie.strength >= SPEAKS ? fromTie(tie) : undefined);
  if (special !== undefined) {
    return {
      ...special,
      note: join(special.note, `It is ${answer}, as you asked.`, mood, followed === undefined ? details : ""),
      evidence: [...special.evidence, ...evidence],
    };
  }
  return plain(
    "direction",
    join(sentence(answer, "as you asked"), mood, details, whoPlays(release)),
    evidence,
  );
};

/** Where on a record the name is that was asked for: a sentence about it, and the fact behind it. */
const nameHere = (release: Release, named: Named): readonly [text: string, fact: string] => {
  const { artist, label, title } = release;
  switch (named.at) {
    case "artist":
      return [`This one is by ${artistOf(release)}.`, `the artist, ${artist}`];
    case "title":
      return [`This one is called ${titleOf(release)}.`, `the title, ${title}`];
    case "label":
      return [`This one is on ${label}.`, `the label, ${label}`];
    case "album":
      return [
        `This is ${titleOf(release)} by ${artistOf(release)}.`,
        `artist and title, ${artist}, ${title}`,
      ];
    case "player": {
      const { player } = named;
      const person = { artistId: player.artistId, name: player.name, leads: false, credit: player };
      return [roleHere(person, release), `the credits, ${creditFact(person)}`];
    }
  }
};

/** Why a record answers a direction that is a name. */
const answersName = (release: Release, { direction }: Listener, named: Named, tie: Tie | undefined): Body => {
  const asked = direction?.text ?? "";
  const [text, fact] = nameHere(release, named);
  return enrich(
    plain(
      "direction",
      join(`You asked for ${quote(asked)}.`, text, sentence(edition(release), filedUnder(release))),
      [`Your direction: ${asked}`, `Matches: ${fact}`],
    ),
    release,
    tie,
  );
};

/** Why a record is on a thread the listener follows. */
const onFollowed = (release: Release, thread: ThreadRef, { votes }: Listener): Body => {
  const { kind, name } = thread;
  const about = `thread:${thread.id}`;
  if (kind === "player") {
    const isThem = ({ artistId }: Person) => artistId === playerIdOf(thread);
    const here = peopleOf(release).find(isThem);
    const known = votes.find((vote) => vote.verdict === "like" && peopleOf(vote.release).some(isThem));
    return plain(
      about,
      join(
        `You follow ${name}${known === undefined ? "" : `, who is on ${titleOf(known.release)}`}.`,
        here === undefined ? "" : roleHere(here, release),
      ),
      [`You follow: ${name}`, ...(here === undefined ? [] : [`Here, ${creditFact(here)}`])],
    );
  }
  const what =
    kind === "label" && !isVarious(release) ? `This one on the label is by ${artistOf(release)}.` : "";
  return plain(about, join(`You follow ${name}.`, what, sentence(edition(release), filedUnder(release))), [
    `You follow: ${name}`,
  ]);
};

const opening = (release: Release, hasLikes: boolean): Body => {
  const [scene = "this one"] = stylesOf(release);
  return plain(
    "opening",
    hasLikes
      ? join(
          `Still here from the opening crate. Nothing you have liked points to ${scene} yet.`,
          sentence(edition(release), filedUnder(release)),
          whoPlays(release),
        )
      : join(
          choose(release, [
            `An opening question: how about ${scene}?`,
            `Before I know your taste, a door into ${scene}.`,
            `Somewhere to begin: ${scene}.`,
          ]),
          sentence(edition(release), filedUnder(release)),
          whoPlays(release),
          "Like it or pass, and the next picks will follow.",
        ),
    [
      hasLikes
        ? "None of your likes shares a player, label or style with it"
        : "Picked to learn your taste, not from it",
    ],
  );
};

/** Says why a record is in the crate, from facts about it and what the listener said and liked. */
export const writeNote = (
  release: Release,
  found: Found,
  listener: Listener,
  judgement: Judgement,
  told: Told = new Map(),
): Note => {
  const { byMeaning, direction, lane, own, query, thread } = found;
  const how =
    query === ""
      ? []
      : [byMeaning ? `Found by meaning, close to: ${query}` : `Found by looking for: ${query}`];
  const say = (as: Lane, body: Body): Note => ({ ...body, lane: as, evidence: [...body.evidence, ...how] });
  const asWritten = (): Note => ({ ...plain("own", own?.note ?? "", own?.evidence ?? []), lane });
  // The agent wrote its note in a conversation, for a reason these rules do not know.
  if (own !== null && lane === "asked") return asWritten();

  // Nothing ruled out is ever added, so this one was here first, on top or set aside.
  if (judgement.isUnwanted(release)) {
    return say(
      // About a request, so it is written again once the request is gone.
      "asked",
      plain(
        "ruled-out",
        join(
          "This was here before you asked to leave out records like it.",
          sentence(edition(release), filedUnder(release)),
          whoPlays(release),
        ),
        ["You asked to leave out records like this"],
      ),
    );
  }

  const tie = bestTie(release, listener, told);
  const leader = judgement.followed(release);
  const followed = leader === undefined ? undefined : onFollowed(release, leader, listener);
  const named = judgement.named(release);
  if (named !== undefined) return say("asked", answersName(release, listener, named, tie));
  const match = judgement.matchOf(release, found);
  if (match !== undefined && judgement.isAsked(release)) {
    return say("asked", answersDirection(release, listener, match, followed, tie));
  }
  if (match !== undefined && judgement.isMoodAlone) {
    // Nothing but a mood was asked for, so all there is to say about it is a guess.
    const evidence = [
      `Your direction: ${listener.direction?.text}`,
      ...match.guesses.map((guess) => `A guess at the mood: ${guess}`),
    ];
    const text = join(moodText(match), sentence(edition(release), filedUnder(release)));
    return say("asked", enrich(plain("direction", text, evidence), release, tie));
  }
  if (followed !== undefined) return say("asked", followed);
  if (match !== undefined && listener.direction !== null) {
    // A mood was not part of what the catalog looked for, unless by meaning.
    const asked = listener.direction.text;
    const { moods, search } = listener.direction.reading;
    const isCompared = match.byMeaning && (moods.length === 0 || found.meantFor === asked);
    const text = quote(isCompared ? search : leftToFind(search).join(" ") || search);
    const catalog = release.source._tag === "Fixture" ? "The invented catalog" : "Discogs";
    return say(
      "asked",
      enrich(
        plain(
          "direction",
          join(
            match.byMeaning
              ? `The catalog puts this near ${text}, though its tags do not say so outright.`
              : `${catalog} lists this for ${text}, though its tags do not say so outright.`,
            match.unheard.length === 0 ? "" : `Nothing in the catalog says ${list(match.unheard)}.`,
            sentence(edition(release), filedUnder(release)),
          ),
          [
            `Your direction: ${asked}`,
            ...(match.found === null ? [] : [`What speaks for it: ${match.found}`]),
            ...match.guesses.map((guess) => `A guess at the mood: ${guess}`),
          ],
        ),
        release,
        tie,
      ),
    );
  }
  if (thread !== null && judgement.stanceOf(thread) === "explore") {
    return say(
      "side-step",
      enrich(
        plain(
          `thread:${thread.id}`,
          join(`Exploring around ${thread.name}.`, sentence(edition(release), filedUnder(release))),
          [`You asked to explore: ${thread.name}`],
        ),
        release,
        tie,
      ),
    );
  }
  if (own !== null && tie?.kind !== "people") return asWritten();
  if (tie !== undefined) {
    return lane === "side-step" && tie.kind === "styles"
      ? say("side-step", fromTie(tie, "A side step."))
      : say("close", fromTie(tie));
  }
  if (lane === "asked") {
    const what = direction === null ? (thread?.name ?? query) : quote(direction);
    // An older version understood the same words in another way.
    const isStillAsked = direction !== null && direction === listener.direction?.text;
    return say(
      "asked",
      plain(
        STALE,
        join(
          isStillAsked
            ? `Found for ${what}, but the catalog does not say that it matches.`
            : `Found earlier, when you asked for ${what === "" ? "something else" : what}.`,
          sentence(edition(release), filedUnder(release)),
          whoPlays(release),
        ),
        [
          isStillAsked
            ? `Your direction: ${direction}. Nothing shows that this matches it`
            : "You no longer ask for this, and none of your likes leads here",
        ],
      ),
    );
  }
  const seed = listener.votes.find(
    ({ albumKey, verdict }) => verdict === "like" && found.seeds.includes(albumKey),
  );
  if (lane !== "wildcard" && seed !== undefined) {
    const led = byMeaning
      ? `The catalog describes this much like ${titleOf(seed.release)}, which you liked`
      : `A search that began at ${titleOf(seed.release)}, which you liked, led here`;
    return say(lane === "side-step" ? "side-step" : "close", {
      ...plain(
        `album:${seed.albumKey}`,
        join(
          `${led}, though they share no player, label or style.`,
          sentence(edition(release), filedUnder(release)),
          whoPlays(release),
        ),
        [likedFact(seed)],
      ),
      seeds: [seed.albumKey],
    });
  }
  const hasLikes = listener.votes.some(({ verdict }) => verdict === "like");
  if (lane === "wildcard") {
    return say(
      "wildcard",
      plain(
        "wildcard",
        join(
          hasLikes
            ? choose(release, [
                "Nothing you have liked points here, and that is the idea.",
                "A wildcard, to see if the door is open.",
                "Far from your likes on purpose.",
              ])
            : "A wildcard, to see if the door is open.",
          sentence(edition(release), filedUnder(release)),
          whoPlays(release),
        ),
        [hasLikes ? "A wildcard: none of your likes led here" : "A wildcard: nothing you said led here"],
      ),
    );
  }
  return say("start", opening(release, hasLikes));
};

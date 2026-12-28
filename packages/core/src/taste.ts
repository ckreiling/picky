import type {
  AlbumKey,
  Direction,
  Match,
  Release,
  Sleeve,
  Stance,
  Thread,
  ThreadKind,
  ThreadRef,
  Trail,
  Verdict,
  VoteId,
} from "@picky/contracts";
import { albumKeyOf, labelOf } from "@picky/contracts";

import { leftToFind, nameToFind } from "./direction.ts";
import { guessMood } from "./mood.ts";
import type { Origin } from "./plan.ts";
import {
  instrumentOf,
  isIdentified,
  isOn,
  isVarious,
  leadersOf,
  type Named,
  nameIdOf,
  nameKeyOf,
  peopleOf,
  playerIdOf,
  playersOf,
  stylesOf,
  threadId,
  threadsOf,
  weightOf,
  whereNamed,
} from "./threads.ts";

/** A record the listener owns, from their export. Nothing else in that file is kept. */
export interface OwnedRecord {
  readonly releaseId: number;
  readonly artist: string;
  readonly title: string;
  readonly label: string | null;
}

export interface Judged {
  readonly voteId: VoteId;
  readonly albumKey: AlbumKey;
  readonly verdict: Verdict;
  readonly release: Release;
}

/** A record nobody judged yet, with how it was found. */
export interface Waiting extends Sleeve {
  readonly origin: Origin | null;
  /** The listener put it at the back without judging it. */
  readonly isAside: boolean;
}

/** Everything known about the listener at one moment. Ranking is a function of this. */
export interface Listener {
  /** The votes that count, newest first. */
  readonly votes: ReadonlyArray<Judged>;
  /** The records nobody judged yet, in crate order. The first one may be on screen. */
  readonly waiting: ReadonlyArray<Waiting>;
  /** How many of the waiting records were picked because of a like. */
  readonly grounded: number;
  /** What the listener said about threads, newest first. */
  readonly stances: ReadonlyArray<{ readonly thread: ThreadRef; readonly stance: Stance }>;
  readonly direction: Direction | null;
  readonly owned: ReadonlyArray<OwnedRecord>;
  /** How many digs there were. Rotates what the next one tries. */
  readonly digs: number;
}

interface Tally {
  readonly thread: ThreadRef;
  liked: number;
  passed: number;
  owned: number;
  readonly likedAlbums: Array<string>;
  readonly ownedAlbums: Array<string>;
}

const ownedThreads = ({ artist, label: written }: OwnedRecord): ReadonlyArray<ThreadRef> => {
  const label = labelOf({ label: written });
  return [
    ...(isVarious({ artist })
      ? []
      : [{ id: threadId("artist", artist), kind: "artist" as const, name: artist }]),
    ...(label === null ? [] : [{ id: threadId("label", label), kind: "label" as const, name: label }]),
  ];
};

/**
 * Finds the thread with an id for one that has only a name, as in a collection
 * or a record stored by an older version. Nothing is guessed when two liked
 * artists or labels share the name.
 */
const identify = (votes: ReadonlyArray<Judged>) => {
  const known = new Map<string, ThreadRef | null>();
  for (const { release, verdict } of votes) {
    // A pass on someone says nothing about who was meant before.
    if (verdict !== "like") continue;
    for (const thread of threadsOf(release)) {
      const name = nameIdOf(thread);
      if (name === thread.id) continue;
      const other = known.get(name);
      known.set(name, other === undefined || other?.id === thread.id ? thread : null);
    }
  }
  return (thread: ThreadRef): ThreadRef => known.get(thread.id) ?? thread;
};

/** What was kept for a thread, under its id or under its name. */
const lookIn = <A>(kept: ReadonlyMap<string, A>, thread: ThreadRef): A | undefined =>
  kept.get(thread.id) ?? kept.get(nameIdOf(thread));

type Spoken = Listener["stances"][number];

/**
 * The stances as they count now, from the newest to the oldest. Older versions
 * went by name, and let the listener follow the catalog's word for no label.
 */
export const settleStances = (
  stances: ReadonlyArray<Spoken>,
  votes: ReadonlyArray<Judged>,
): ReadonlyArray<Spoken> => {
  const settled = new Map<string, Spoken>();
  const identified = identify(votes);
  for (const { stance, thread: written } of stances) {
    if (written.kind === "label" && labelOf({ label: written.name }) === null) continue;
    const thread = identified(written);
    if (!settled.has(thread.id)) settled.set(thread.id, { thread, stance });
  }
  return [...settled.values()];
};

/** Counts, for each thread, the distinct albums that were liked, passed or are owned. */
const tally = ({ owned, votes }: Listener): ReadonlyMap<string, Tally> => {
  const tallies = new Map<string, Tally>();
  const identified = identify(votes);
  const of = (written: ThreadRef) => {
    const thread = identified(written);
    const known = tallies.get(thread.id);
    if (known !== undefined) return known;
    const fresh: Tally = { thread, liked: 0, passed: 0, owned: 0, likedAlbums: [], ownedAlbums: [] };
    tallies.set(thread.id, fresh);
    return fresh;
  };
  // A vote is for an album, and an album has one vote, so pressings never count twice.
  for (const { release, verdict } of votes) {
    for (const thread of threadsOf(release)) {
      const entry = of(thread);
      if (verdict === "like") {
        entry.liked += 1;
        entry.likedAlbums.push(release.title);
      } else entry.passed += 1;
    }
  }
  const albums = new Set<string>();
  for (const record of owned) {
    const album = nameKeyOf(record);
    if (albums.has(album)) continue;
    albums.add(album);
    for (const thread of ownedThreads(record)) {
      const entry = of(thread);
      entry.owned += 1;
      if (entry.ownedAlbums.length < 3) entry.ownedAlbums.push(record.title);
    }
  }
  return tallies;
};

const stanceWeight: Record<Exclude<Stance, "pause">, number> = { auto: 0, more: 2, explore: 0.8, less: -2 };

/** How much each kind of thread says about the next record. A shared player says the most. */
const kindWeight: Record<ThreadKind, number> = { player: 1.2, style: 1, artist: 0.8, label: 0.7, place: 0.5 };

export interface Judgement {
  /** Whether the direction is only a mood. Then a guess is the only answer there can be. */
  readonly isMoodAlone: boolean;
  /** Higher fits better. Zero says nothing is known. */
  readonly score: (release: Release) => number;
  /** Whether the listener asked not to see records like this now. */
  isUnwanted(release: Release): boolean;
  /** Whether the release fits what the current direction asks for. */
  isAsked(release: Release): boolean;
  /** Where the release has the name that the direction asks for. */
  named(release: Release): Named | undefined;
  /** How a release answers the direction, by fact and by guess, or `undefined` when it does not. */
  matchOf(
    release: Release,
    origin: Pick<Origin, "byMeaning" | "direction" | "meantFor"> | null,
  ): Match | undefined;
  /** The first thread of the release that the listener asked for more of. */
  followed(release: Release): ThreadRef | undefined;
  /** Whether a waiting record answers something the listener asked for, or is on a thread they follow. */
  fits(sleeve: Waiting): boolean;
  /** Whether it answers the direction. Without one that looks for something, following is what counts. */
  answers(sleeve: Waiting): boolean;
  readonly stanceOf: (thread: ThreadRef) => Stance;
  /** The thread as the listener's choices know it, for a record that only has a name. */
  readonly settled: (thread: ThreadRef) => ThreadRef;
}

/** Where a release has the name that was asked for, in a few words. */
const nameFact = (release: Release, named: Named) =>
  ({
    album: () => "artist and title",
    artist: () => `by ${release.artist}`,
    label: () => `on ${release.label}`,
    title: () => "in the title",
    player: () => (named.at === "player" ? `with ${named.player.name}` : "in the credits"),
  })[named.at]();

const inYears = (release: Release, years: { readonly from: number; readonly to: number } | null) =>
  years === null || (release.year !== null && release.year >= years.from && release.year <= years.to);

/** Turns what is known about the listener into rules for ranking. */
export const judgementOf = (listener: Listener): Judgement => {
  const tallies = tally(listener);
  const stances = new Map(listener.stances.map((spoken) => [spoken.thread.id, spoken]));
  const reading = listener.direction?.reading;
  const avoided = new Set(reading?.avoid.map((name) => name.toLowerCase()));
  const identified = identify(listener.votes);
  const spokenOf = (thread: ThreadRef) =>
    lookIn(stances, identified(thread)) ??
    // Only the name is known, so the newest choice about that name is the best guess.
    listener.stances.find((spoken) => nameIdOf(spoken.thread) === thread.id);
  const stanceOf = (thread: ThreadRef) => spokenOf(thread)?.stance ?? "auto";
  // The words can also be the name of something. "Records from 1978" is not: it is a year, whatever a title says.
  const sought = nameToFind(reading?.search ?? "");
  const words = leftToFind(reading?.search ?? "").join(" ");
  const isMaybeName = words !== "";
  /** The styles and genres of the direction that a release has. A style says more, so genres only stand in. */
  const sortsOf = (release: Release) => {
    const matched = stylesOf(release).filter((style) => reading?.styles.includes(style));
    return matched.length > 0 ? matched : release.genres.filter((genre) => reading?.genres.includes(genre));
  };
  /** Whether the direction names a style, genre, place or year at all. */
  const asksFacts =
    reading !== undefined &&
    ([...reading.styles, ...reading.genres, ...reading.countries].length > 0 || reading.years !== null);
  /** Whether a release is one of the kinds of music that the direction names, if it names any. */
  const isOfSort = (release: Release) =>
    reading === undefined ||
    (reading.styles.length === 0 && reading.genres.length === 0) ||
    sortsOf(release).length > 0;
  const hasFacts = (release: Release) => {
    if (reading === undefined || !asksFacts) return false;
    const { countries, years } = reading;
    return (
      isOfSort(release) &&
      (countries.length === 0 || (release.country !== null && countries.includes(release.country))) &&
      inYears(release, years)
    );
  };
  const moods = reading?.moods ?? [];
  const moodOf = (release: Release) => guessMood(release, moods, reading?.styles);
  const isMoodAlone = moods.length > 0 && !isMaybeName && !asksFacts;
  const named = (release: Release) => (isMaybeName ? whereNamed(release, sought) : undefined);

  const leaning = (thread: ThreadRef) => {
    const { liked = 0, owned = 0, passed = 0 } = lookIn(tallies, identified(thread)) ?? {};
    const stance = stanceOf(thread);
    // Owning is familiarity, not love. A pass is about one album, so it only
    // counts against a thread once there are more passes than likes.
    const votes = liked + Math.min(owned, 4) * 0.12 - Math.max(0, passed - liked) * 0.3;
    const explicit = stance === "pause" ? -4 : stanceWeight[stance];
    // Another one by a liked artist needs no digging, so a like alone does not pull it forward.
    const inferred = thread.kind === "artist" ? Math.min(0, votes) : votes;
    return kindWeight[thread.kind] * (explicit + inferred / (1 + Math.abs(inferred)));
  };
  const spoken = listener.stances.filter(({ stance }) => stance !== "auto").map(({ thread }) => thread);
  const wanted = listener.stances.filter(({ stance }) => stance === "more").map(({ thread }) => thread);
  const followed = (release: Release) => wanted.find((thread) => isOn(release, thread));

  const paused = listener.stances.filter(({ stance }) => stance === "pause").map(({ thread }) => thread);
  /** Known threads that are welcome, among them perhaps one with the name of a paused one. */
  const welcome = [
    ...spoken.filter((thread) => !paused.includes(thread)),
    ...listener.votes
      .filter(({ verdict }) => verdict === "like")
      .flatMap(({ release }) => threadsOf(release)),
  ].filter((thread) => nameIdOf(thread) !== thread.id);
  /** Two have the name, one is paused, and the release does not say which it is. Its full record will. */
  const isUnclear = (release: Release, thread: ThreadRef) =>
    !isIdentified(release, thread) &&
    welcome.some((other) => other.id !== thread.id && nameIdOf(other) === nameIdOf(thread));

  const isUnwanted = (release: Release) =>
    paused.some((thread) => isOn(release, thread) && !isUnclear(release, thread)) ||
    [...stylesOf(release), release.country ?? ""].some((name) => avoided.has(name.toLowerCase())) ||
    // "Fusion, no jazz" still asks for fusion, although the catalog files that under jazz.
    (release.genres.some((name) => avoided.has(name.toLowerCase())) &&
      !stylesOf(release).some((style) => reading?.styles.includes(style)));

  const isAsked = (release: Release) => {
    // "Fusion, no disco" is not answered by a record that is both.
    return !isUnwanted(release) && (hasFacts(release) || named(release) !== undefined);
  };

  /** Whether a release has another year or country than the direction names. */
  const contradicts = (release: Release) =>
    reading !== undefined &&
    ((release.year !== null && !inYears(release, reading.years)) ||
      (reading.countries.length > 0 &&
        release.country !== null &&
        !reading.countries.includes(release.country)));

  // Words that name no style or place can only be answered by the search for them.
  const isFoundFor = (release: Release, asked: string | null) =>
    listener.direction !== null && asked === listener.direction.text && !contradicts(release);

  /** What the catalog says about a release that the direction asks for. */
  const factsOf = (release: Release) => {
    const { country, year } = release;
    return [
      ...sortsOf(release),
      ...(country !== null && reading?.countries.includes(country) === true ? [country] : []),
      ...(reading !== undefined && reading.years !== null && year !== null ? [`${year}`] : []),
    ];
  };
  const matchOf: Judgement["matchOf"] = (release, origin) => {
    if (reading === undefined || reading.search === "" || isUnwanted(release)) return undefined;
    const name = named(release);
    const isFound = isFoundFor(release, origin?.direction ?? null);
    /** A search by meaning compared it with all that was asked for, the mood included. */
    const isClose = isFoundFor(release, origin?.meantFor ?? null);
    const isMeant = isClose || (isFound && origin?.byMeaning === true);
    if (name !== undefined)
      return { facts: [nameFact(release, name)], found: null, mood: null, byMeaning: isMeant };
    const { hints, unknown } = moodOf(release);
    const mood: Match["mood"] =
      moods.length === 0
        ? null
        : isClose
          ? // The catalog compares entries, for all of the moods at once.
            { hints: [{ _tag: "Meaning" }, ...hints], unknown: [] }
          : { hints, unknown };
    const guess = { found: null, mood, byMeaning: isMeant };
    // Every fact that was asked for has to be right. No search makes up for one that is not.
    if (asksFacts && hasFacts(release)) return { facts: factsOf(release), ...guess };
    // The catalog may not know a year or a place. Then the other words can speak for it, if a search
    // compared them. One by facts leaves them out.
    if (asksFacts && !(isMaybeName && isMeant && isOfSort(release))) return undefined;
    if (isMoodAlone && !isMeant) return hints.length === 0 ? undefined : { facts: [], ...guess };
    if (!isFound && !isMeant) return undefined;
    if (!isMeant) return { facts: [], ...guess, found: `a search for “${words}” found it` };
    const compared = isMaybeName ? `“${words}”` : "your words";
    return {
      facts: [],
      ...guess,
      found: isClose && mood !== null ? null : `close in meaning to ${compared}`,
    };
  };
  const isDirected = ({ origin, release }: Waiting) => matchOf(release, origin) !== undefined;

  return {
    isMoodAlone,
    isAsked,
    followed,
    fits: (sleeve) =>
      !isUnwanted(sleeve.release) && (isDirected(sleeve) || followed(sleeve.release) !== undefined),
    answers: (sleeve) =>
      !isUnwanted(sleeve.release) &&
      (reading === undefined || reading.search === ""
        ? followed(sleeve.release) !== undefined
        : isDirected(sleeve)),
    named,
    matchOf,
    stanceOf,
    settled: (thread) =>
      nameIdOf(thread) === thread.id ? (spokenOf(thread)?.thread ?? identified(thread)) : thread,
    isUnwanted,
    score: (release) => {
      const byKind = new Map<ThreadKind, Array<number>>();
      const own = threadsOf(release);
      const also = spoken.filter(
        (thread) => own.every(({ id }) => id !== thread.id) && isOn(release, thread),
      );
      for (const thread of [...own, ...also]) {
        byKind.set(thread.kind, [...(byKind.get(thread.kind) ?? []), leaning(thread)]);
      }
      // The best and the worst of each kind, so ten credits do not outweigh one style.
      const taste = [...byKind.values()].reduce(
        (sum, values) => sum + Math.max(0, ...values) + Math.min(0, ...values),
        0,
      );
      const { isTitled, score } = moodOf(release);
      // A word in the title only decides between two that are otherwise alike.
      const mood = Math.max(-1.5, Math.min(score, 2.5)) * 1.2 + (isTitled ? 0.05 : 0);
      // Without facts the mood is the only thing that tells one find for the words from another.
      if (!isAsked(release)) return taste + (asksFacts ? 0 : mood);
      // "Fusion that crosses into dub" is better served by a record that is both.
      const matched = stylesOf(release).filter((style) => reading?.styles.includes(style)).length;
      return taste + mood + (named(release) === undefined ? 4 : 6) + Math.max(0, matched - 1) * 0.7;
    },
  };
};

const order: Record<ThreadKind, number> = { style: 0, player: 1, label: 2, artist: 3, place: 4 };

const strength = ({ liked, owned, passed, thread }: Tally) =>
  liked * 2 + Math.min(owned, 6) * 0.4 + passed * 0.3 - order[thread.kind] * 0.05;

/** The threads worth showing: every one the listener spoke about, then the strongest. */
export const threadsFor = (listener: Listener, limit = 24): ReadonlyArray<Thread> => {
  const tallies = tally(listener);
  const spoken = listener.stances.filter(({ stance }) => stance !== "auto");
  const describe = (thread: ThreadRef, stance: Stance): Thread => {
    const entry = tallies.get(thread.id);
    return {
      thread,
      stance,
      liked: entry?.liked ?? 0,
      passed: entry?.passed ?? 0,
      owned: entry?.owned ?? 0,
      albums: [...new Set([...(entry?.likedAlbums ?? []), ...(entry?.ownedAlbums ?? [])])].slice(0, 3),
    };
  };
  const spokenIds = new Set(spoken.map(({ thread }) => thread.id));
  const inferred = [...tallies.values()]
    .filter(
      ({ liked, owned, passed, thread }) =>
        !spokenIds.has(thread.id) &&
        // One like has a dozen players on it. They become a thread when a second album agrees.
        (thread.kind === "player" || thread.kind === "artist" || thread.kind === "label"
          ? liked + owned > 1
          : liked > 0 || passed > 1),
    )
    .toSorted((a, b) => strength(b) - strength(a))
    .slice(0, Math.max(0, limit - spoken.length));
  return [
    ...spoken.map(({ stance, thread }) => describe(thread, stance)),
    ...inferred.map(({ thread }) => describe(thread, "auto")),
  ];
};

/** What a player does on a record, and how much that shapes it. */
const creditFor = (release: Release, thread: ThreadRef) =>
  thread.kind === "player"
    ? playersOf(release).find(({ artistId }) => artistId === playerIdOf(thread))
    : undefined;

/** The threads of one record, with the other likes that each one runs through. */
export const trailsOf = (
  release: Release,
  { votes }: Listener,
  { settled, stanceOf }: Judgement,
): ReadonlyArray<Trail> => {
  const likes = votes.filter(
    (vote) => vote.verdict === "like" && nameKeyOf(vote.release) !== nameKeyOf(release),
  );
  const leaders = new Set(leadersOf(release).map(({ artistId }) => artistId));
  const isLedByAll = (liked: Release) => {
    const there = new Set(peopleOf(liked).map(({ artistId }) => artistId));
    return leaders.size > 0 && [...leaders].every((artistId) => there.has(artistId));
  };
  const isShared = (liked: Release, thread: ThreadRef) =>
    isOn(liked, thread) ||
    // The artist of this record can be a player on another one.
    (thread.kind === "artist" && isLedByAll(liked));
  return threadsOf(release)
    .map(settled)
    .map((thread) => {
      const credit = creditFor(release, thread);
      const liked = likes.filter((like) => isShared(like.release, thread)).map((like) => like.release.title);
      return {
        trail: { thread, stance: stanceOf(thread), role: credit ? instrumentOf(credit) : null, liked },
        rank: liked.length * 10 + (credit === undefined ? 2.8 - order[thread.kind] * 0.1 : weightOf(credit)),
      };
    })
    .toSorted((a, b) => b.rank - a.rank)
    .map(({ trail }) => trail);
};

/** Says whether the listener owns an album, whatever its pressing. An export has no masters. */
export const ownedAlbums = (owned: ReadonlyArray<OwnedRecord>) => {
  const ids = new Set(owned.map(({ releaseId }) => releaseId));
  const names = new Set(owned.map(nameKeyOf));
  return (release: Release) =>
    (release.source._tag === "Discogs" && ids.has(release.source.releaseId)) || names.has(nameKeyOf(release));
};

const hasMaster = (key: AlbumKey) => key.startsWith("discogs/master/");

/** Says whether an album is already in the crate, judged or owned, whatever its pressing. */
export const knownAlbums = ({ owned, votes, waiting }: Listener) => {
  const keys = new Set<AlbumKey>();
  const names = new Map<string, Set<AlbumKey>>();
  const isOwned = ownedAlbums(owned);
  const add = (release: Release) => {
    const key = albumKeyOf(release.source);
    keys.add(key);
    const name = nameKeyOf(release);
    names.set(name, (names.get(name) ?? new Set()).add(key));
  };
  for (const { release } of [...votes, ...waiting]) add(release);
  return {
    add,
    has: (release: Release) => {
      const key = albumKeyOf(release.source);
      const name = nameKeyOf(release);
      if (keys.has(key) || isOwned(release)) return true;
      // Two masters with one name are two works, such as two self-titled albums.
      // Without a master on both sides, the same name is taken as the same album.
      return [...(names.get(name) ?? [])].some((other) => !hasMaster(other) || !hasMaster(key));
    },
  };
};

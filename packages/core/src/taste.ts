import type {
  AlbumKey,
  Direction,
  Release,
  Sleeve,
  Stance,
  Thread,
  ThreadKind,
  ThreadRef,
  Verdict,
  VoteId,
} from "@picky/contracts";
import { albumKeyOf } from "@picky/contracts";

import { isVarious, nameKeyOf, stylesOf, threadId, threadsOf } from "./threads.ts";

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

/** Everything known about the listener at one moment. Ranking is a function of this. */
export interface Listener {
  /** The votes that count, newest first. */
  readonly votes: ReadonlyArray<Judged>;
  /** The records nobody judged yet, in crate order. The first one may be on screen. */
  readonly waiting: ReadonlyArray<Sleeve>;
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

const ownedThreads = ({ artist, label }: OwnedRecord): ReadonlyArray<ThreadRef> => [
  ...(isVarious({ artist })
    ? []
    : [{ id: threadId("artist", artist), kind: "artist" as const, name: artist }]),
  ...(label === null ? [] : [{ id: threadId("label", label), kind: "label" as const, name: label }]),
];

/** Counts, for each thread, the distinct albums that were liked, passed or are owned. */
const tally = ({ owned, votes }: Listener): ReadonlyMap<string, Tally> => {
  const tallies = new Map<string, Tally>();
  const of = (thread: ThreadRef) => {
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
  /** Higher fits better. Zero says nothing is known. */
  readonly score: (release: Release) => number;
  /** Whether the listener asked not to see records like this now. */
  isUnwanted(release: Release): boolean;
  /** Whether the release fits what the current direction asks for. */
  isAsked(release: Release): boolean;
  readonly stanceOf: (thread: ThreadRef) => Stance;
}

const inYears = (release: Release, years: { readonly from: number; readonly to: number } | null) =>
  years === null || (release.year !== null && release.year >= years.from && release.year <= years.to);

/** Turns what is known about the listener into rules for ranking. */
export const judgementOf = (listener: Listener): Judgement => {
  const tallies = tally(listener);
  const stances = new Map(listener.stances.map(({ stance, thread }) => [thread.id, stance]));
  const reading = listener.direction?.reading;
  const avoided = new Set(reading?.avoid.map((name) => name.toLowerCase()));

  const leaning = (thread: ThreadRef) => {
    const { liked = 0, owned = 0, passed = 0 } = tallies.get(thread.id) ?? {};
    const stance = stances.get(thread.id) ?? "auto";
    // Owning is familiarity, not love. A pass is about one album, so it only
    // counts against a thread once there are more passes than likes.
    const votes = liked + Math.min(owned, 4) * 0.12 - Math.max(0, passed - liked) * 0.3;
    const explicit = stance === "pause" ? -4 : stanceWeight[stance];
    return kindWeight[thread.kind] * (explicit + votes / (1 + Math.abs(votes)));
  };

  const isAsked = (release: Release) => {
    if (reading === undefined) return false;
    const { countries, styles, years } = reading;
    if (styles.length === 0 && countries.length === 0 && years === null) return false;
    return (
      (styles.length === 0 || stylesOf(release).some((style) => styles.includes(style))) &&
      (countries.length === 0 || (release.country !== null && countries.includes(release.country))) &&
      inYears(release, years)
    );
  };

  return {
    isAsked,
    stanceOf: (thread) => stances.get(thread.id) ?? "auto",
    isUnwanted: (release) =>
      threadsOf(release).some((thread) => stances.get(thread.id) === "pause") ||
      [...stylesOf(release), release.country ?? ""].some((name) => avoided.has(name.toLowerCase())),
    score: (release) => {
      const byKind = new Map<ThreadKind, Array<number>>();
      for (const thread of threadsOf(release)) {
        byKind.set(thread.kind, [...(byKind.get(thread.kind) ?? []), leaning(thread)]);
      }
      // The best and the worst of each kind, so ten credits do not outweigh one style.
      const taste = [...byKind.values()].reduce(
        (sum, values) => sum + Math.max(0, ...values) + Math.min(0, ...values),
        0,
      );
      if (!isAsked(release)) return taste;
      // "Fusion that crosses into dub" is better served by a record that is both.
      const matched = stylesOf(release).filter((style) => reading?.styles.includes(style)).length;
      return taste + 4 + Math.max(0, matched - 1) * 0.7;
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

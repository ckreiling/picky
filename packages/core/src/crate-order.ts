import {
  type AlbumKey,
  albumKeyOf,
  CRATE_VOTES,
  isMoodGuessed,
  type Lane,
  labelOf,
  type Release,
  type VoteId,
} from "@picky/contracts";

import { readDirection } from "./direction.ts";
import { handwritten } from "./fixture.ts";
import { type Found, type Note, STALE, writeNote } from "./notes.ts";
import type { SearchPath } from "./plan.ts";
import {
  type Judgement,
  judgementOf,
  knownAlbums,
  type Listener,
  ownedAlbums,
  type Waiting,
} from "./taste.ts";
import {
  isOn,
  isSameArtist,
  isSameLabel,
  isVarious,
  makeLeaderKeys,
  peopleOf,
  threadNamed,
} from "./threads.ts";

/** Waiting records past this many are let go. A later dig can find them again. */
const MOST_WAITING = 24;
/** With a direction, a followed thread that has this many waiting can wait itself. */
export const FOLLOWED = 2;
/** With this many others waiting, a find for an earlier request is no longer needed. */
const ENOUGH = 6;
/** One record in this many comes from further away, so the crate keeps asking questions. */
const SURPRISE_EVERY = 5;
/** How many records back a repeated artist, label or reason still counts. */
const RECENT = 3;

const isSurprise = (lane: Lane) => lane === "wildcard" || lane === "side-step";

const isNoLabel = (label: string) => labelOf({ label }) === null;

const NAMED_LABEL = /^label: (?<label>.*)$/;

/** Leaves out a search for the catalog's word for no label, which older versions made. */
const withoutNoLabel = (query: string) =>
  query
    .split(", ")
    .filter((fact) => {
      const label = NAMED_LABEL.exec(fact)?.groups?.["label"];
      return label === undefined || !isNoLabel(label);
    })
    .join(", ");

const factAfter = (evidence: ReadonlyArray<string>, start: string) =>
  evidence.find((fact) => fact.startsWith(start))?.slice(start.length);

/** What a record was found for. The version before this one wrote that only in the evidence. */
const askedFor = (
  { direction, lane, own, thread }: Found,
  evidence: ReadonlyArray<string>,
  release: Release,
): Pick<Found, "direction" | "thread"> => {
  if (direction !== null || thread !== null || own !== null || (lane !== "asked" && lane !== "side-step")) {
    return { direction, thread };
  }
  const name = factAfter(evidence, lane === "asked" ? "You follow: " : "You asked to explore: ");
  return {
    direction: lane === "asked" ? (factAfter(evidence, "Your direction: ") ?? null) : null,
    thread: (name === undefined ? undefined : threadNamed(release, name)) ?? null,
  };
};

/** What is known about how a waiting record was found, also when an older version stored it. */
export const foundOf = ({ evidence, lane, note, origin, release }: Waiting): Found => {
  const found = origin ?? {
    lane,
    query: "",
    seeds: [],
    direction: null,
    thread: null,
    own: { note, evidence },
    byMeaning: false,
    meantFor: null,
  };
  const { own, query } = found;
  const { direction, thread } = askedFor(found, evidence, release);
  return {
    ...found,
    direction,
    query: withoutNoLabel(query),
    thread: thread?.kind === "label" && isNoLabel(thread.name) ? null : thread,
    // The agent's notes are about a request. The others on invented records come with Picky.
    own: release.source._tag === "Fixture" && found.lane === "start" ? handwritten(release) : own,
  };
};

/** Whether the listener asked for this very artist. Then one more by them is the point, not a repetition. */
const isAskedArtist = (release: Release, judgement: Judgement) =>
  judgement.named(release)?.at === "artist" || judgement.followed(release)?.kind === "artist";

/** Whether a record was found for something the listener no longer asks for, and nothing else speaks for it. */
export const isStale = (sleeve: Waiting, listener: Listener, judgement: Judgement) =>
  !judgement.fits(sleeve) && writeNote(sleeve.release, foundOf(sleeve), listener, judgement).about === STALE;

/**
 * Lets go of the least of too many. What fits goes last, and the few on a
 * followed thread go after that: the next dig would only look for them again.
 */
const trimmed = (
  queue: ReadonlyArray<Waiting>,
  { stances }: Listener,
  judgement: Judgement,
): ReadonlyArray<Waiting> => {
  const kept = [...queue];
  const followed = stances.filter(({ stance }) => stance === "more").map(({ thread }) => thread);
  const isScarce = ({ release }: Waiting) =>
    followed.some(
      (thread) =>
        isOn(release, thread) && kept.filter((other) => isOn(other.release, thread)).length <= FOLLOWED,
    );
  while (kept.length > MOST_WAITING) {
    const unfit = kept.findLastIndex((sleeve) => !judgement.fits(sleeve));
    const plenty = unfit >= 0 ? unfit : kept.findLastIndex((sleeve) => !isScarce(sleeve));
    kept.splice(plenty >= 0 ? plenty : kept.length - 1, 1);
  }
  return kept;
};

/** A note that is no longer the best thing to say about a waiting record. */
export interface Rewritten extends Pick<Note, "evidence" | "lane" | "note"> {
  readonly albumKey: AlbumKey;
  /** The words a record came with, so a later note can go back to them. */
  readonly found: Found;
}

/** A liked record with a note from an older version. */
export interface Dated extends Waiting {
  readonly voteId: VoteId;
}

/** Writes notes of liked records again, from what the listener had liked and asked for by then. */
export const correctNotes = (dated: ReadonlyArray<Dated>, listener: Listener): ReadonlyArray<Rewritten> =>
  dated.map((sleeve) => {
    const found = foundOf(sleeve);
    const { lane: foundIn, thread } = found;
    // What the listener asked for when they liked it, which its evidence has, or else when it was found.
    const direction = factAfter(sleeve.evidence, "Your direction: ") ?? found.direction;
    const then: Listener = {
      ...listener,
      votes: listener.votes.filter(({ voteId }) => voteId < sleeve.voteId),
      stances: thread === null ? [] : [{ thread, stance: foundIn === "side-step" ? "explore" : "more" }],
      direction:
        direction === null
          ? null
          : { text: direction, scope: "crate", reading: readDirection(direction), votesLeft: CRATE_VOTES },
    };
    const { evidence, lane, note } = writeNote(sleeve.release, found, then, judgementOf(then));
    return { albumKey: sleeve.albumKey, evidence, lane, note, found };
  });

const isSame = (sleeve: Waiting, { evidence, lane, note }: Note) =>
  sleeve.note === note &&
  sleeve.lane === lane &&
  sleeve.evidence.length === evidence.length &&
  sleeve.evidence.every((fact, index) => fact === evidence[index]);

/**
 * Sorts what waits behind the current record, best first and varied, and says
 * again why each one is there. The current record stays where it is, and so
 * does its note, unless that is about something the listener asked for, or
 * should be: they may just have changed it, so the note has to say so. After a vote, nobody has read the current
 * one yet, so then it gets a new note too.
 */
export const arrangeCrate = (
  listener: Listener,
  judgement: Judgement,
  front: "read" | "unread" = "read",
  /** Whether a dig just ended. Then finds for an earlier request make room, unless that leaves too few. */
  isSettled = false,
): {
  readonly order: ReadonlyArray<AlbumKey>;
  readonly remove: ReadonlyArray<AlbumKey>;
  readonly notes: ReadonlyArray<Rewritten>;
} => {
  const { direction, owned, votes, waiting } = listener;
  const [current, ...rest] = waiting;
  const isOwned = ownedAlbums(owned);
  const liked = votes.filter(({ verdict }) => verdict === "like");
  const wanted = rest.filter(({ release }) => !judgement.isUnwanted(release) && !isOwned(release));

  const scored = wanted
    .filter(({ isAside }) => !isAside)
    .map((sleeve) => {
      const { about, lane, weight } = writeNote(sleeve.release, foundOf(sleeve), listener, judgement);
      const fits = judgement.fits(sleeve);
      const match = judgement.matchOf(sleeve.release, sleeve.origin);
      return {
        sleeve,
        about,
        lane,
        fits,
        answers: judgement.answers(sleeve),
        isMeant: match !== undefined && match.byMeaning && isMoodGuessed(match),
        score:
          judgement.score(sleeve.release) +
          weight +
          (fits && !judgement.isAsked(sleeve.release) ? 1.5 : 0) +
          // Of two that have the facts, the one that may have the mood too comes first.
          (match !== undefined && match.facts.length > 0 && isMoodGuessed(match) ? 1 : 0) -
          // One more by a leader the listener already has is the least of discoveries.
          (!fits && liked.some(({ release }) => isSameArtist(release, sleeve.release)) ? 1.2 : 0),
      };
    });

  type Scored = (typeof scored)[number];
  const ordered: Array<Pick<Scored, "about" | "answers" | "sleeve">> =
    current === undefined ? [] : [{ about: "", answers: judgement.answers(current), sleeve: current }];
  /** What a record loses for being like the ones just before it. */
  const repeats = ({ about, sleeve: { release } }: Scored) =>
    ordered
      .slice(-RECENT)
      .toReversed()
      .reduce((sum, { about: before, sleeve }, back) => {
        const isNear = back === 0;
        return (
          sum +
          (sleeve.release.artist === release.artist && !isAskedArtist(release, judgement)
            ? isNear
              ? 20
              : 1.5
            : 0) +
          (isSameLabel(release, sleeve.release) ? (isNear ? 0.8 : 0.4) : 0) +
          (before === about ? (isNear ? 0.8 : 0.4) : 0)
        );
      }, 0);
  const left = [...scored];
  const isSeeking = direction !== null && direction.reading.search !== "";
  /** Whether a record repeats the leader of an answer just before it, whom nobody asked for by name. */
  const isSameAgain = ({ sleeve: { release } }: Scored) => {
    const before = ordered.at(-1);
    return (
      before?.answers === true &&
      before.sleeve.release.artist === release.artist &&
      !isAskedArtist(release, judgement)
    );
  };
  while (left.length > 0) {
    // What the listener asked for comes before anything they only follow or like. With follows alone,
    // it comes right after the record on screen when that is none of it, and is mixed in from there.
    const isAnswerDue = isSeeking || (ordered.length === 1 && ordered[0]?.answers === false);
    const answers = isAnswerDue
      ? left.filter((candidate) => candidate.answers && !isSameAgain(candidate))
      : [];
    // With a direction the listener said where to look, so surprises wait their turn.
    const wantsSurprise = direction === null && (ordered.length - 1) % SURPRISE_EVERY === SURPRISE_EVERY - 2;
    // What a search by meaning came close to is the best guess at a mood, so it comes first.
    const meant = answers.filter(({ isMeant }) => isMeant);
    const pool =
      answers.length > 0
        ? meant.length > 0
          ? meant
          : answers
        : wantsSurprise && left.some(({ lane }) => isSurprise(lane))
          ? left.filter(({ lane }) => isSurprise(lane))
          : left;
    const [next] = pool
      .map((candidate) => ({ candidate, worth: candidate.score - repeats(candidate) }))
      .toSorted((a, b) => b.worth - a.worth);
    if (next === undefined) break;
    left.splice(left.indexOf(next.candidate), 1);
    ordered.push(next.candidate);
  }

  const queue = ordered.slice(current === undefined ? 0 : 1);
  // Found for something the listener no longer asks for, and nothing else speaks for it.
  const fresh = queue.filter(({ about, sleeve }) => about !== STALE || judgement.fits(sleeve));
  const kept = [
    ...trimmed(
      (isSettled && fresh.length >= ENOUGH ? fresh : queue).map(({ sleeve }) => sleeve),
      listener,
      judgement,
    ),
    // The listener was told that these wait, so they do, even when a request now rules them out.
    ...rest.filter(({ isAside, release }) => isAside && !isOwned(release)),
  ];
  const keeps = new Set(kept.map(({ albumKey }) => albumKey));

  const told = new Map<string, number>();
  const notes = (current === undefined ? [] : [current, ...kept]).flatMap(
    (sleeve): ReadonlyArray<Rewritten> => {
      const found = foundOf(sleeve);
      const isAboutRequest = sleeve.lane === "asked" || found.thread !== null || judgement.fits(sleeve);
      if (sleeve === current && front === "read" && !isAboutRequest) return [];
      const note = writeNote(sleeve.release, found, listener, judgement, told);
      told.set(note.about, (told.get(note.about) ?? 0) + 1);
      const { evidence, lane, note: text } = note;
      return isSame(sleeve, note) ? [] : [{ albumKey: sleeve.albumKey, evidence, lane, note: text, found }];
    },
  );
  return {
    order: kept.map(({ albumKey }) => albumKey),
    remove: rest.map(({ albumKey }) => albumKey).filter((key) => !keeps.has(key)),
    notes,
  };
};

const OTHER_MEDIA = /\b(?:CDr?|SACD|Cassette|8-Track|Reel|File|DVD|Blu-ray|MiniDisc|VHS)\b/i;

const isAlbum = ({ pressing, source }: Release) => {
  if (source._tag === "Fixture") return true;
  const format = pressing ?? "";
  return (
    /\b(?:LP|Album|Mini-Album)\b/i.test(format) &&
    !/Unofficial|Test Pressing|Transcription|Single\b/i.test(format) &&
    !OTHER_MEDIA.test(format)
  );
};

/** Whether a full record is an album on vinyl. A search result may leave the medium out, this may not. */
export const isVinylAlbum = (release: Release) =>
  isAlbum(release) && (release.source._tag === "Fixture" || /\b(?:Vinyl|LP)\b/i.test(release.pressing ?? ""));

/** Records in one dig by leaders the listener already has, unless they asked for more of them. */
const MOST_FAMILIAR = 1;

export interface Candidate {
  readonly release: Release;
  readonly path: SearchPath;
  readonly score: number;
}

/** What two entries for one album can have in common. The catalogs do not both know every master. */
const identitiesOf = ({ source }: Release) => [albumKeyOf(source), `${source._tag}/${source.releaseId}`];

/** How many albums count as close in meaning. After those a search is only guessing. */
const MOST_MOODY = 12;

interface Line {
  readonly path: SearchPath;
  readonly releases: ReadonlyArray<Release>;
  /** Whether the search by meaning found these for a mood. */
  readonly isMeant: boolean;
  /** What a search by meaning came closest to for the direction, compared with its mood if it has one. */
  readonly closest: ReadonlyArray<Release>;
  taken: number;
}

const isNamed = ({ path }: Line) => Number(path.isName === true);

/**
 * Chooses which finds to look at closely, one at a time, while more of them
 * come in. The path that had the fewest turns is next, so one line of thought
 * cannot fill the crate, and one that answers late still gets its share.
 */
export const makeChooser = (listener: Listener, judgement: Judgement) => {
  const known = knownAlbums(listener);
  const { votes, waiting } = listener;
  const judged = votes.filter(({ verdict }) => verdict === "like");
  const here = [...waiting, ...judged].map((entry) => entry.release);
  const lines: Array<Line> = [];
  /** The artists chosen so far. */
  const chosen: Array<string> = [];
  let familiar = 0;
  let leaderOf = makeLeaderKeys([]);
  let leaders = new Set<string>();
  /** The finds of each path that are still to be had, best first. */
  let open = new Map<Line, Array<Candidate>>();

  /** Another record by a leader who is already in the crate or liked. */
  const isMoreOfTheSame = (release: Release) => leaders.has(leaderOf(release.artist));

  const candidatesOf = ({ path, releases }: Line) =>
    releases
      .filter((release) => isAlbum(release) && !judgement.isUnwanted(release))
      .filter((release) => path.isName !== true || judgement.named(release) !== undefined)
      // Looking for a musician elsewhere means on someone else's record.
      .filter(
        (release) => path.lane === "asked" || path.query.credit === undefined || !isMoreOfTheSame(release),
      )
      .map((release, index): Candidate => ({
        release,
        path,
        score:
          judgement.score(release) +
          // The catalog's own order counts too: it knows what was searched for.
          (1 - index / releases.length) * 1.5 -
          (isVarious(release) || /Compilation/i.test(release.pressing ?? "") ? 2 : 0),
      }))
      .toSorted((a, b) => b.score - a.score);

  /** The albums a search by meaning came closest to, each once, in its own order. */
  const closestOf = (releases: ReadonlyArray<Release>) => {
    const albums = new Set<string>();
    return releases.filter((release) => {
      if (!isAlbum(release) || judgement.isUnwanted(release)) return false;
      const key = albumKeyOf(release.source);
      return !albums.has(key) && albums.size < MOST_MOODY && albums.add(key).size > 0;
    });
  };

  const take = (line: Line): Candidate | undefined => {
    const left = open.get(line) ?? [];
    for (let candidate = left.shift(); candidate !== undefined; candidate = left.shift()) {
      const { path, release } = candidate;
      const artist = leaderOf(release.artist);
      const most = path.query.artist === undefined && !isAskedArtist(release, judgement) ? 1 : 3;
      if (known.has(release) || chosen.filter((name) => leaderOf(name) === artist).length >= most) continue;
      if (path.lane !== "asked" && isMoreOfTheSame(release)) {
        if (familiar >= MOST_FAMILIAR) continue;
        familiar += 1;
      }
      known.add(release);
      chosen.push(release.artist);
      line.taken += 1;
      return candidate;
    }
    return undefined;
  };

  return {
    /** Tells whether a release is among what a search by meaning came closest to so far, for the direction. */
    meant: () => {
      const close = new Set(lines.flatMap(({ closest }) => closest.flatMap(identitiesOf)));
      return (release: Release) => identitiesOf(release).some((identity) => close.has(identity));
    },
    /** Offers what one path found. */
    add: (path: SearchPath, releases: ReadonlyArray<Release>, byMeaning: boolean) => {
      const isMeant = path.isMood === true && byMeaning;
      // A search for the other words alone says nothing about the mood.
      const isWhole = path.isMood === true || listener.direction?.reading.moods.length === 0;
      const near = path.isDirection === true && byMeaning && isWhole ? closestOf(releases) : [];
      lines.push({
        path,
        // For a mood only the closest count. A fact is right or wrong, however close the rest is.
        releases: isMeant ? near : releases,
        isMeant,
        closest: near,
        taken: 0,
      });
      // One search may spell a leader in a way that shows who another one meant.
      const all = lines.flatMap((line) => line.releases);
      leaderOf = makeLeaderKeys([...here, ...all].map(({ artist }) => artist));
      leaders = new Set(here.filter((release) => !isVarious(release)).map(({ artist }) => leaderOf(artist)));
      open = new Map(lines.map((line) => [line, candidatesOf(line)]));
    },
    /** The next one worth a closer look, or `undefined` when there is none for now. `isMeant` asks for one by mood. */
    next: (isMeant = false): Candidate | undefined => {
      // Something with the very name is worth more than anything close to it.
      for (const line of lines.toSorted((a, b) => isNamed(b) - isNamed(a) || a.taken - b.taken)) {
        if (isMeant && !line.isMeant) continue;
        const candidate = take(line);
        if (candidate !== undefined) return candidate;
      }
      return undefined;
    },
  };
};

/** Chooses from all finds at once. */
export const chooseCandidates = (
  finds: ReadonlyArray<{ readonly path: SearchPath; readonly releases: ReadonlyArray<Release> }>,
  listener: Listener,
  judgement: Judgement,
  limit: number,
): ReadonlyArray<Candidate> => {
  const chooser = makeChooser(listener, judgement);
  for (const { path, releases } of finds) chooser.add(path, releases, false);
  const chosen: Array<Candidate> = [];
  while (chosen.length < limit) {
    const candidate = chooser.next();
    if (candidate === undefined) break;
    chosen.push(candidate);
  }
  return chosen;
};

/** Whether the full record is what its path was looking for. Searches match names loosely. */
export const isAsSearched = (release: Release, { query, thread }: SearchPath) => {
  const { credit } = query;
  if (
    credit !== undefined &&
    // Playing on it, not engineering it: the note names what they play.
    !peopleOf(release).some(({ artistId }) => artistId === credit.artistId)
  ) {
    return false;
  }
  // The note will say "you follow this", so it has to be this.
  return thread === undefined || isOn(release, thread);
};

/**
 * Whether a musician was followed to a record by a leader the listener already
 * has. A search result may spell that leader in a way nobody could tell.
 */
export const isBackAtTheLeader = (
  release: Release,
  { lane, query }: SearchPath,
  { votes, waiting }: Listener,
) =>
  lane !== "asked" &&
  query.credit !== undefined &&
  [...waiting, ...votes.filter(({ verdict }) => verdict === "like")].some((known) =>
    isSameArtist(known.release, release),
  );

/** Whether a listener can look at it and listen to it. Invented records are drawn and silent. */
export const isComplete = (release: Release) =>
  release.source._tag === "Fixture" || (release.coverUrl !== null && release.videos.length > 0);

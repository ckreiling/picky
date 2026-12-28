import { type AlbumKey, CRATE_VOTES, type Lane, labelOf, type Release, type VoteId } from "@picky/contracts";

import { readDirection } from "./direction.ts";
import { handwritten } from "./fixture.ts";
import { type Found, type Note, writeNote } from "./notes.ts";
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
    const { direction, lane: foundIn, thread } = found;
    // What the listener asked for when it was found, whether or not they still do.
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
      return {
        sleeve,
        about,
        lane,
        fits,
        answers: judgement.answers(sleeve),
        score:
          judgement.score(sleeve.release) +
          weight +
          (fits && !judgement.isAsked(sleeve.release) ? 1.5 : 0) -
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
    const pool =
      answers.length > 0
        ? answers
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

  const kept = [
    ...ordered.map(({ sleeve }) => sleeve).slice(current === undefined ? 0 : 1, MOST_WAITING),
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

/**
 * Chooses which finds to look at closely, in order. Paths take turns, so one
 * line of thought cannot fill the crate.
 */
export const chooseCandidates = (
  finds: ReadonlyArray<{ readonly path: SearchPath; readonly releases: ReadonlyArray<Release> }>,
  listener: Listener,
  judgement: Judgement,
  limit: number,
): ReadonlyArray<Candidate> => {
  const known = knownAlbums(listener);
  const { votes, waiting } = listener;
  const judged = votes.filter(({ verdict }) => verdict === "like");
  const here = [...waiting, ...judged].map((entry) => entry.release);
  const leaderOf = makeLeaderKeys(
    [...here, ...finds.flatMap(({ releases }) => releases)].map(({ artist }) => artist),
  );
  const leaders = new Set(
    here.filter((release) => !isVarious(release)).map(({ artist }) => leaderOf(artist)),
  );
  /** Another record by a leader who is already in the crate or liked. */
  const isMoreOfTheSame = (release: Release) => leaders.has(leaderOf(release.artist));
  const lines = finds.map(({ path, releases }) =>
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
      .toSorted((a, b) => b.score - a.score),
  );
  const chosen: Array<Candidate> = [];
  const artists = new Map<string, number>();
  let familiar = 0;
  const take = (line: Array<Candidate>): Candidate | undefined => {
    for (let candidate = line.shift(); candidate !== undefined; candidate = line.shift()) {
      const { path, release } = candidate;
      const artist = leaderOf(release.artist);
      const most = path.query.artist === undefined && !isAskedArtist(release, judgement) ? 1 : 3;
      if (known.has(release) || (artists.get(artist) ?? 0) >= most) continue;
      if (path.lane !== "asked" && isMoreOfTheSame(release)) {
        if (familiar >= MOST_FAMILIAR) continue;
        familiar += 1;
      }
      known.add(release);
      artists.set(artist, (artists.get(artist) ?? 0) + 1);
      return candidate;
    }
    return undefined;
  };
  while (chosen.length < limit) {
    const round = lines.map(take).filter((candidate) => candidate !== undefined);
    if (round.length === 0) break;
    chosen.push(...round);
  }
  return chosen.slice(0, limit);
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

import type { AlbumKey, Release, Sleeve } from "@picky/contracts";

import type { SearchPath } from "./plan.ts";
import { type Judgement, knownAlbums, type Listener, ownedAlbums } from "./taste.ts";
import { isVarious, nameKeyOf, threadId, threadsOf } from "./threads.ts";

/** Waiting records past this many are let go. A later dig can find them again. */
const MOST_WAITING = 24;
/** One record in this many comes from further away, so the crate keeps asking questions. */
const SURPRISE_EVERY = 5;

const isSurprise = ({ lane }: Sleeve) => lane === "wildcard" || lane === "side-step";

/** Sorts what waits behind the current record, best first, without two in a row by one artist. */
export const arrangeCrate = (
  { owned, waiting }: Listener,
  judgement: Judgement,
): { readonly order: ReadonlyArray<AlbumKey>; readonly remove: ReadonlyArray<AlbumKey> } => {
  const [current, ...rest] = waiting;
  const isOwned = ownedAlbums(owned);
  const wanted = rest.filter(({ release }) => !judgement.isUnwanted(release) && !isOwned(release));
  const scored = wanted
    .map((sleeve) => ({ sleeve, score: judgement.score(sleeve.release) }))
    .toSorted((a, b) => b.score - a.score);
  const ordered: Array<Sleeve> = [];
  let previous = current;
  while (scored.length > 0) {
    const wantsSurprise = ordered.length % SURPRISE_EVERY === SURPRISE_EVERY - 2;
    const fits = (sleeve: Sleeve) =>
      sleeve.release.artist !== previous?.release.artist && (!wantsSurprise || isSurprise(sleeve));
    const found = scored.findIndex(({ sleeve }) => fits(sleeve));
    const apart = scored.findIndex(({ sleeve }) => sleeve.release.artist !== previous?.release.artist);
    const [next] = scored.splice(Math.max(0, found >= 0 ? found : apart), 1);
    if (next === undefined) break;
    ordered.push(next.sleeve);
    previous = next.sleeve;
  }
  const kept = ordered.slice(0, MOST_WAITING - 1).map(({ albumKey }) => albumKey);
  const keeps = new Set(kept);
  return { order: kept, remove: rest.map(({ albumKey }) => albumKey).filter((key) => !keeps.has(key)) };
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
  const lines = finds.map(({ path, releases }) =>
    releases
      .filter((release) => isAlbum(release) && !judgement.isUnwanted(release))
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
  const take = (line: Array<Candidate>): Candidate | undefined => {
    for (let candidate = line.shift(); candidate !== undefined; candidate = line.shift()) {
      const { path, release } = candidate;
      const artist = nameKeyOf({ artist: release.artist, title: "" });
      const most = path.query.artist === undefined ? 1 : 3;
      if (known.has(release) || (artists.get(artist) ?? 0) >= most) continue;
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
  if (credit !== undefined && !release.credits.some(({ artistId }) => artistId === credit.artistId)) {
    return false;
  }
  // The note will say "you asked for more of this", so it has to be this.
  if (thread === undefined || thread.kind === "player") return true;
  if (thread.kind === "artist") {
    return [release.artist, ...release.artist.split(", ")].some(
      (artist) => threadId("artist", artist) === thread.id,
    );
  }
  return threadsOf(release).some(({ id }) => id === thread.id);
};

/** Whether a listener can look at it and listen to it. Invented records are drawn and silent. */
export const isComplete = (release: Release) =>
  release.source._tag === "Fixture" || (release.coverUrl !== null && release.videos.length > 0);

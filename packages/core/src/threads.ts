import {
  type Credit,
  labelOf,
  type Release,
  spellingsOf,
  type ThreadKind,
  type ThreadRef,
} from "@picky/contracts";

const PLAYS =
  /\b(?:accordion|bandoneon|banjo|bass|berimbau|bongos?|cello|clarinet|clavinet|congas?|contrabass|cuica|drums?|featuring|flute|fl[uü]gelhorn|guitars?|harmonica|harp|horn|kalimba|keyboards?|koto|mandolin|marimba|oboe|organ|percussion|performer|piano|sax(?:ophone)?|shakuhachi|sitar|soloist|synthesi[sz]er|synth|tabla|timbales|trombone|trumpet|tuba|vibraphone|viola|violin|vocals?|voice|whistle)\b/i;
const DOES_NOT_PLAY =
  /\b(?:arrang\w+|artwork|coach|compos\w+|conduct\w+|cover|design\w*|direct\w+|edited|editor|engineer\w*|executive|layout|liner|lyrics|mastered|mix\w*|photography|produc\w+|programmed by|recorded|recording|supervis\w+|tech|technician|tuner|written)\b/i;

/**
 * The parts of a role that are playing or singing. Discogs joins several roles
 * with commas, and puts details in brackets: "Engineer [Drums, Bass]" plays nothing.
 */
const playedIn = (role: string) =>
  role
    .replace(/\[[^\]]*\]/g, "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => PLAYS.test(part) && !DOES_NOT_PLAY.test(part));

/** Whether a credit is for playing or singing, not for engineering, writing or artwork. */
export const isPlayer = ({ role }: Credit) => playedIn(role).length > 0;

/** The first instrument of a credit, such as "drums", without its detail in brackets. */
export const instrumentOf = ({ role }: Credit) => (playedIn(role)[0] ?? role).toLowerCase();

const NOBODY =
  /^(?:various(?: artists)?|unknown(?: artists?)?|no artist|anonymous|uncredited|traditional|trad\.?)$/i;

/** Whether a name is the catalog's way to say that there is none. It has an id too, shared by thousands. */
const isNobody = (name: string) => NOBODY.test(name.trim());

/** Whether no artist is named on the cover, as on a compilation. */
export const isVarious = ({ artist }: Pick<Release, "artist">) => isNobody(artist);

/** Someone on a record: a player in the credits, or an artist whose name is on the cover. */
export interface Person {
  readonly artistId: number;
  readonly name: string;
  readonly leads: boolean;
  /** What they are credited with, or `null` for a leader without a credit of their own. */
  readonly credit: Credit | null;
}

const JOINS = /\s*(?:[,&/=+]|\b(?:and|feat|featuring|with|vs)\b\.?)\s*/i;

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/**
 * Whether a credited name is also on the cover. Ids decide who the leaders
 * are, so someone else with the same name is not one. A full name inside a
 * longer one is a band called after them, such as "Ada Example Trio". A first
 * name inside a longer one is a coincidence.
 */
const isNamedOn = ({ artist, leaders }: Release, name: string) => {
  const wanted = name.toLowerCase().trim();
  const names = (leaders.length > 0 ? leaders.map((leader) => leader.name) : artist.split(JOINS)).map((one) =>
    one.toLowerCase().trim(),
  );
  if (names.includes(wanted)) return leaders.length === 0;
  return (
    /\s/.test(wanted) &&
    names.some((one) => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(wanted)}(?![\\p{L}\\p{N}])`, "u").test(one))
  );
};

/** Keeps what was worked out about a release. Sorting asks the same about every like for every record. */
const remembered = <A>(work: (release: Release) => A) => {
  const known = new WeakMap<Release, { readonly value: A }>();
  return (release: Release): A => {
    const kept = known.get(release);
    if (kept !== undefined) return kept.value;
    const value = work(release);
    known.set(release, { value });
    return value;
  };
};

/** The artists whose names are on the cover, without the catalog's words for nobody. */
export const leadersOf = remembered((release) => release.leaders.filter(({ name }) => !isNobody(name)));

/** Everyone who plays on a record, each once. */
export const peopleOf = remembered((release): ReadonlyArray<Person> => {
  const people = new Map<number, Person>();
  for (const { artistId, name } of isVarious(release) ? [] : leadersOf(release)) {
    people.set(artistId, { artistId, name, leads: true, credit: null });
  }
  for (const credit of release.credits) {
    if (!isPlayer(credit) || isNobody(credit.name)) continue;
    const { artistId, name } = credit;
    const known = people.get(artistId);
    if (known?.credit) continue;
    people.set(artistId, {
      artistId,
      name: known?.name ?? name,
      leads: known !== undefined || isNamedOn(release, name),
      credit,
    });
  }
  return [...people.values()];
});

const peopleById = remembered(
  (release) => new Map(peopleOf(release).map((person) => [person.artistId, person])),
);

/** Someone on a record, by their id. */
export const personOn = (release: Release, artistId: number) => peopleById(release).get(artistId);

/** The players on a record, without the artist whose name is on the cover. */
export const playersOf = remembered((release): ReadonlyArray<Credit> =>
  peopleOf(release).flatMap(({ credit, leads }) => (credit === null || leads ? [] : [credit])),
);

const RHYTHM = /\b(?:bass|drums?|percussion|congas?)\b/i;
const LEAD =
  /\b(?:guitars?|piano|keyboards?|organ|sax(?:ophone)?|trumpet|synth(?:esi[sz]er)?|flute|vibraphone)\b/i;
const SECTION = /\b(?:backing|chorus|choir|strings?|viola|violin|cello|contrabass)\b/i;

/** How much a player shapes a record, as far as a role can tell. A string section says little. */
export const weightOf = ({ role, tracks }: Credit) => {
  const played = playedIn(role).join(", ");
  return (
    (SECTION.test(played) ? 0 : RHYTHM.test(played) ? 3 : LEAD.test(played) ? 2 : 1) +
    (tracks === null ? 0.5 : 0)
  );
};

/** Genres stand in when nobody filled in a style. */
export const stylesOf = ({ genres, styles }: Release) => (styles.length > 0 ? styles : genres);

export const decadeOf = (year: number) => Math.floor(year / 10) * 10;

export const threadId = (kind: ThreadKind, name: string) =>
  `${kind}:${name.toLowerCase().normalize("NFC")}`.slice(0, 200);

/**
 * Two artists or two labels can have one name, so their threads go by id when
 * it is known. Search results, older records and collections only have names.
 */
const identified = (kind: "artist" | "label", ids: ReadonlyArray<number>, name: string) =>
  thread(kind, name, ids.length === 0 ? undefined : `${kind}#${ids.toSorted((a, b) => a - b).join("+")}`);

const IDS = /^(?:artist|label)#(?<ids>[\d+]+)$/;

const idsOf = ({ id }: ThreadRef) => IDS.exec(id)?.groups?.["ids"]?.split("+").map(Number);

/** The id a thread has where only its name is known. */
export const nameIdOf = ({ id, kind, name }: ThreadRef) =>
  kind === "artist" || kind === "label" ? threadId(kind, name) : id;

/** Whether a record says which artist or label of a name it is by or on. */
export const isIdentified = (release: Release, { kind }: ThreadRef) =>
  kind === "artist" ? leadersOf(release).length > 0 : kind !== "label" || release.labelId !== undefined;

const thread = (kind: ThreadKind, name: string, id = threadId(kind, name)): ThreadRef => ({
  id,
  kind,
  name: name.slice(0, 200),
});

export const playerThread = ({ artistId, name }: Credit): ThreadRef =>
  thread("player", name, `player:${artistId}`);

const PLAYER_ID = /^player:(?<id>\d+)$/;

/** The Discogs artist behind a player thread. */
export const playerIdOf = ({ id }: ThreadRef) => {
  const found = PLAYER_ID.exec(id)?.groups?.["id"];
  return found === undefined ? undefined : Number(found);
};

const labelThreads = (release: Release) => {
  const label = labelOf(release);
  const { labelId } = release;
  return label === null ? [] : [identified("label", labelId === undefined ? [] : [labelId], label)];
};

/** Every thread a record belongs to: what a listener could want more or less of. */
export const threadsOf = remembered((release): ReadonlyArray<ThreadRef> => [
  ...stylesOf(release).map((style) => thread("style", style)),
  ...(isVarious(release)
    ? []
    : [
        identified(
          "artist",
          leadersOf(release).map(({ artistId }) => artistId),
          release.artist,
        ),
      ]),
  ...labelThreads(release),
  ...(release.country === null || release.year === null
    ? []
    : [thread("place", `${release.country}, ${decadeOf(release.year)}s`)]),
  ...playersOf(release).map(playerThread),
]);

/**
 * The thread of a record with this name, also of someone who is on it without
 * a thread of their own there, such as one of two artists on the cover.
 */
export const threadNamed = (release: Release, name: string): ThreadRef | undefined => {
  const own = threadsOf(release).find((known) => known.name === name);
  if (own !== undefined) return own;
  const person = peopleOf(release).find((known) => known.name === name);
  if (person !== undefined) return thread("player", name, `player:${person.artistId}`);
  return release.artist.split(", ").includes(name) ? thread("artist", name) : undefined;
};

/** The parts of a place thread, such as "Japan, 1970s". */
export const placeOf = ({ name }: ThreadRef) => {
  const found = /^(?<country>.+), (?<decade>\d{4})s$/.exec(name)?.groups;
  const country = found?.["country"];
  const decade = Number(found?.["decade"]);
  return country === undefined ? undefined : { country, years: { from: decade, to: decade + 9 } };
};

/** Whether a record is on a thread. A player counts on their own records too. */
export const isOn = (release: Release, thread: ThreadRef): boolean => {
  if (thread.kind === "player") {
    const wanted = playerIdOf(thread);
    return peopleOf(release).some(({ artistId }) => artistId === wanted);
  }
  const ids = idsOf(thread);
  if (thread.kind === "artist") {
    if (ids !== undefined && leadersOf(release).length > 0) {
      return ids.every((id) => leadersOf(release).some(({ artistId }) => artistId === id));
    }
    return [release.artist, ...release.artist.split(", ")].some(
      (artist) => threadId("artist", artist) === nameIdOf(thread),
    );
  }
  if (thread.kind === "label") {
    if (ids !== undefined && release.labelId !== undefined) return ids.includes(release.labelId);
    return labelThreads(release).some((label) => nameIdOf(label) === nameIdOf(thread));
  }
  return threadsOf(release).some(({ id }) => id === thread.id);
};

/** Whether two records are on the same label. Ids decide when both have them. */
export const isSameLabel = (a: Release, b: Release) => {
  const [one, other] = [labelOf(a), labelOf(b)];
  if (one === null || other === null) return false;
  if (a.labelId !== undefined && b.labelId !== undefined) return a.labelId === b.labelId;
  return one.toLowerCase() === other.toLowerCase();
};

/** The words of a text, compared without case or accents. */
export const wordsOf = (text: string): ReadonlyArray<string> =>
  text
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase()
    .match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];

/** Where on a record some words are. */
export type Named =
  | { readonly at: "album" | "artist" | "label" | "title" }
  | { readonly at: "player"; readonly player: Credit };

/** Finds the one name on a record that has all the words, so that asking for it finds it. */
export const whereNamed = (release: Release, words: ReadonlyArray<string>): Named | undefined => {
  if (words.length === 0) return undefined;
  const has = (...names: ReadonlyArray<string | null>) => {
    const known = new Set(names.flatMap((name) => wordsOf(name ?? "")));
    return words.every((word) => known.has(word));
  };
  if (!isVarious(release) && has(release.artist)) return { at: "artist" };
  if (has(release.title)) return { at: "title" };
  if (has(labelOf(release))) return { at: "label" };
  const player = playersOf(release).find(({ name }) => has(name));
  if (player !== undefined) return { at: "player", player };
  return has(release.artist, release.title) ? { at: "album" } : undefined;
};

const bare = (text: string) =>
  text
    .normalize("NFKD")
    .toLowerCase()
    // "Name (2)" and "Name*" are how Discogs tells names apart, not part of them.
    .replace(/\(\d+\)|\*/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");

/** Matches the same album under another release id. Used with care: see `isSameAlbum`. */
export const nameKeyOf = ({ artist, title }: { readonly artist: string; readonly title: string }) =>
  `${bare(artist)}|${bare(title)}`;

/** Every spelling of an artist, reduced to what can be compared. */
const spelledAs = (artist: string) =>
  spellingsOf(artist)
    .map(bare)
    .filter((name) => name !== "");

/**
 * Tells which names are one artist. A search has no ids, and it writes one
 * artist in several ways: "Takanaka = 高中正義", "Masayoshi Takanaka = 高中正義".
 * Names that share a spelling, also through a third one, get the same key.
 */
export const makeLeaderKeys = (artists: Iterable<string>) => {
  const leads = new Map<string, string>();
  const find = (name: string): string => {
    const next = leads.get(name);
    return next === undefined || next === name ? name : find(next);
  };
  for (const artist of artists) {
    const [first, ...others] = spelledAs(artist);
    if (first !== undefined) for (const other of others) leads.set(find(other), find(first));
  }
  return (artist: string) => find(spelledAs(artist)[0] ?? "");
};

/** Whether two records are by the same leader. Ids decide when both have them. */
export const isSameArtist = (a: Release, b: Release) => {
  if (isVarious(a) || isVarious(b)) return false;
  if (leadersOf(a).length > 0 && leadersOf(b).length > 0) {
    return leadersOf(a).some(({ artistId }) => leadersOf(b).some((other) => other.artistId === artistId));
  }
  const names = new Set(spelledAs(a.artist));
  return spelledAs(b.artist).some((name) => names.has(name));
};

/** The artists two records by the same leader have in common, and who else leads the first one. */
export const sharedLeaders = (release: Release, other: Release) => {
  const isThere = ({ artistId }: Release["leaders"][number]) =>
    leadersOf(other).some((leader) => leader.artistId === artistId);
  return {
    shared: leadersOf(release)
      .filter(isThere)
      .map(({ name }) => name),
    others: leadersOf(release).filter((leader) => leadersOf(other).length > 0 && !isThere(leader)),
  };
};

/** Labels so large that sharing one says little about two records. */
const MAJOR =
  /^(?:A&M|Arista|Atlantic|Capitol|CBS|Columbia|Decca|EMI|Elektra|Epic|Fontana|Island|London|MCA|Mercury|MGM|Odeon|Parlophone|Philips|Polydor|RCA|Reprise|Toshiba|United Artists|Universal|Vertigo|Victor|Virgin|Warner)\b/i;

export const isMajorLabel = (label: string) => MAJOR.test(label);

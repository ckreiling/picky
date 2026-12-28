import type { Credit, Release, ThreadKind, ThreadRef } from "@picky/contracts";

const PLAYS =
  /\b(?:accordion|bandoneon|banjo|bass|berimbau|bongos?|cello|clarinet|clavinet|congas?|contrabass|cuica|drums?|featuring|flute|fl[uü]gelhorn|guitars?|harmonica|harp|horn|kalimba|keyboards?|koto|mandolin|marimba|oboe|organ|percussion|performer|piano|sax(?:ophone)?|shakuhachi|sitar|soloist|synthesi[sz]er|synth|tabla|timbales|trombone|trumpet|tuba|vibraphone|viola|violin|vocals?|voice|whistle)\b/i;
const DOES_NOT_PLAY =
  /\b(?:arranged|artwork|composed|conductor|cover|design|directed|edited|engineer|executive|layout|liner|lyrics|mastered|mixed|photography|produced|producer|programmed by|recorded|supervised|technician|written)\b/i;

/** Whether a credit is for playing or singing, not for engineering, writing or artwork. */
export const isPlayer = ({ role }: Credit) =>
  // Discogs joins several roles with commas. One that plays is enough.
  role.split(",").some((part) => PLAYS.test(part) && !DOES_NOT_PLAY.test(part));

/** The first instrument of a credit, such as "drums", without its detail in brackets. */
export const instrumentOf = ({ role }: Credit) => {
  const parts = role.split(",").map((part) => part.replace(/\[[^\]]*\]/g, "").trim());
  return (parts.find((part) => PLAYS.test(part) && !DOES_NOT_PLAY.test(part)) ?? parts[0] ?? role)
    .toLowerCase()
    .trim();
};

const VARIOUS = /^(?:various|unknown artist|no artist)$/i;

export const isVarious = ({ artist }: Pick<Release, "artist">) => VARIOUS.test(artist);

/** The players on a record, without the artist whose name is on the cover. */
export const playersOf = (release: Release): ReadonlyArray<Credit> => {
  const leaders = release.artist.toLowerCase();
  const seen = new Set<number>();
  return release.credits.filter((credit) => {
    if (seen.has(credit.artistId) || !isPlayer(credit)) return false;
    if (leaders.includes(credit.name.toLowerCase())) return false;
    seen.add(credit.artistId);
    return true;
  });
};

/** Genres stand in when nobody filled in a style. */
export const stylesOf = ({ genres, styles }: Release) => (styles.length > 0 ? styles : genres);

export const decadeOf = (year: number) => Math.floor(year / 10) * 10;

export const threadId = (kind: ThreadKind, name: string) =>
  `${kind}:${name.toLowerCase().normalize("NFC")}`.slice(0, 200);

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

/** Every thread a record belongs to: what a listener could want more or less of. */
export const threadsOf = (release: Release): ReadonlyArray<ThreadRef> => [
  ...stylesOf(release).map((style) => thread("style", style)),
  ...(isVarious(release) ? [] : [thread("artist", release.artist)]),
  ...(release.label === null ? [] : [thread("label", release.label)]),
  ...(release.country === null || release.year === null
    ? []
    : [thread("place", `${release.country}, ${decadeOf(release.year)}s`)]),
  ...playersOf(release).map(playerThread),
];

/** The parts of a place thread, such as "Japan, 1970s". */
export const placeOf = ({ name }: ThreadRef) => {
  const found = /^(?<country>.+), (?<decade>\d{4})s$/.exec(name)?.groups;
  const country = found?.["country"];
  const decade = Number(found?.["decade"]);
  return country === undefined ? undefined : { country, years: { from: decade, to: decade + 9 } };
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

import type { MoodHint, Release } from "@picky/contracts";

import { stylesOf, wordsOf } from "./threads.ts";

// A mood is not in any catalog, and nothing here has heard a record. So these
// are guesses, from what tends to be on a record of that mood: a word in its
// title, or a tag. Picky only ever shows them as guesses, each with its reason.

interface Mood {
  /** How a listener says it. */
  readonly says: ReadonlyArray<string>;
  /** Words in a title that lean this way. They also describe the mood to a search by meaning. */
  readonly titles: ReadonlyArray<string>;
  /** Styles that lean this way, and styles that lean the other way. */
  readonly tags: ReadonlyArray<string>;
  readonly against: ReadonlyArray<string>;
}

const HARSH = [
  "Noise",
  "Industrial",
  "Hardcore",
  "Punk",
  "Black Metal",
  "Death Metal",
  "Hard Rock",
  "Heavy Metal",
];
const RESTLESS = ["Free Jazz", "Free Improvisation", "Big Band", "Dixieland", "Ragtime", "Swing", "Big Beat"];

const MOODS: ReadonlyArray<Mood> = [
  {
    says: [
      "late at night", "late night", "late nights", "at night", "night time", "nighttime", "nocturnal", "after hours",
      "after dark", "after midnight", "midnight", "small hours", "night", "nights", "evening",
    ],
    titles: [
      "night", "nights", "midnight", "moon", "moonlight", "nocturne", "evening", "twilight", "dusk", "dream", "dreams",
      "stars", "nuit", "noche", "noite", "notte", "nacht",
    ],
    tags: ["Ballad", "Cool Jazz", "Downtempo", "Ambient", "Trip Hop", "Smooth Jazz", "Dark Ambient"],
    against: [...HARSH, ...RESTLESS],
  },
  {
    says: ["warm", "warmth", "cosy", "cozy", "tender", "intimate"],
    titles: ["warm", "warmth", "tender", "tenderly", "embrace", "fireside", "velvet"],
    tags: ["Ballad", "Soul-Jazz", "Bossa Nova", "Bossanova", "Soul", "Neo Soul", "Lovers Rock", "MPB", "Gospel"],
    against: [...HARSH, "Free Improvisation", "Free Jazz", "Dark Ambient", "Coldwave", "Darkwave"],
  },
  {
    says: [
      "mellow", "calm", "calming", "quiet", "soft", "gentle", "relaxed", "relaxing", "laid back", "chill", "chilled",
      "chilled out", "peaceful", "soothing", "slow",
    ],
    titles: ["quiet", "peace", "peaceful", "silence", "soft", "gentle", "still", "slow", "calm", "lullaby"],
    tags: ["Ballad", "Ambient", "New Age", "Cool Jazz", "Downtempo", "Bossa Nova", "Bossanova", "Easy Listening", "Acoustic"],
    against: [...HARSH, ...RESTLESS],
  },
  {
    says: ["dreamy", "dreamlike", "hazy", "floating", "drifting", "airy", "spacey", "spacious", "atmospheric"],
    titles: ["dream", "dreams", "cloud", "clouds", "sky", "mist", "float", "floating", "drift", "stars", "space", "ocean"],
    tags: ["Ambient", "Dream Pop", "New Age", "Ethereal", "Shoegaze", "Space Rock", "Balearic", "Downtempo"],
    against: [...HARSH, "Ragtime", "Dixieland", "Big Band"],
  },
  {
    says: ["dark", "moody", "brooding", "ominous", "haunting", "haunted", "eerie", "noir", "smoky", "gloomy"],
    titles: ["dark", "darkness", "shadow", "shadows", "black", "ghost", "ghosts", "smoke", "haunted", "midnight"],
    tags: ["Darkwave", "Dark Ambient", "Coldwave", "Trip Hop", "Drone", "Goth Rock", "Industrial"],
    against: ["Easy Listening", "Bubblegum", "Novelty", "Dixieland", "Ragtime"],
  },
  {
    says: ["driving", "energetic", "upbeat", "uptempo", "up tempo", "fast", "fiery", "intense", "wild", "loud"],
    titles: ["fire", "burning", "run", "running", "wild", "power", "energy", "explosion", "ride", "speed"],
    tags: ["Hard Bop", "Funk", "Jazz-Funk", "Jazz-Rock", "Afrobeat", "Punk", "Techno", "Boogie", "Garage Rock"],
    against: ["Ambient", "Ballad", "New Age", "Drone", "Easy Listening", "Dark Ambient"],
  },
  {
    says: ["sunny", "bright", "summery", "breezy", "happy", "joyful", "uplifting", "cheerful", "sunday morning", "morning"],
    titles: ["sun", "sunny", "sunshine", "summer", "morning", "sunrise", "happy", "joy", "beach", "breeze", "day"],
    tags: ["Bossa Nova", "Bossanova", "Samba", "MPB", "Highlife", "City Pop", "Balearic", "Calypso", "Lovers Rock"],
    against: [...HARSH, "Darkwave", "Dark Ambient", "Coldwave", "Drone"],
  },
  {
    says: ["sad", "melancholy", "melancholic", "lonely", "bittersweet", "wistful", "heartbroken"],
    titles: ["blue", "lonely", "alone", "tears", "goodbye", "sorrow", "lament", "sad", "cry", "autumn", "saudade"],
    tags: ["Ballad", "Fado", "Folk", "Chanson", "Modern Classical", "Neo-Classical"],
    against: ["Disco", "Boogie", "Samba", "Dixieland", "Novelty", "Italo-Disco"],
  },
  {
    says: ["hypnotic", "meditative", "trance like", "repetitive", "trippy", "mesmerising", "mesmerizing"],
    titles: ["meditation", "meditations", "om", "ritual", "mantra", "circle", "spiral", "prayer", "journey"],
    tags: ["Minimal", "Drone", "Dub Techno", "Dub", "Krautrock", "Modal", "Tribal", "Indian Classical", "Ambient"],
    against: ["Dixieland", "Ragtime", "Novelty", "Pop Rock", "Musical"],
  },
  {
    says: ["romantic", "sensual", "sexy", "seductive"],
    titles: ["love", "lover", "lovers", "kiss", "heart", "romance", "desire", "amor", "amour"],
    tags: ["Ballad", "Bolero", "Lovers Rock", "Soul", "Bossa Nova", "Bossanova", "Smooth Jazz", "Chanson"],
    against: [...HARSH, "Free Improvisation", "Free Jazz"],
  },
  {
    says: ["rainy", "rain", "autumnal", "autumn", "wintry", "winter", "cold", "icy"],
    titles: ["rain", "autumn", "winter", "snow", "ice", "november", "december", "storm", "grey", "cold", "leaves"],
    tags: ["Ballad", "Ambient", "Modern Classical", "Coldwave", "Folk", "Cool Jazz"],
    against: ["Samba", "Calypso", "Italo-Disco", "Disco", "Soca"],
  },
  {
    says: ["danceable", "dance", "dancing", "dancefloor", "dance floor", "party", "groovy", "grooving"],
    titles: ["dance", "dancing", "dancer", "groove", "party", "move", "boogie", "shake"],
    tags: ["Disco", "Boogie", "Funk", "Jazz-Funk", "House", "Afrobeat", "Samba", "Italo-Disco", "Salsa", "Boogaloo"],
    against: ["Ambient", "Drone", "Ballad", "New Age", "Modern Classical", "Dark Ambient"],
  },
]; // prettier-ignore

const said = new Map(MOODS.flatMap((mood) => mood.says.map((phrase) => [phrase, mood] as const)));
/** Longest first, so "late at night" is not read as "night". */
const PHRASES = [...said.keys()].toSorted((a, b) => b.length - a.length);

/** Finds the moods in some words that are lower case and have spaces around them, and what is left. */
export const recogniseMoods = (text: string) => {
  let rest = text;
  const found: Array<{ readonly at: number; readonly phrase: string }> = [];
  for (const phrase of PHRASES) {
    const at = rest.indexOf(` ${phrase} `);
    if (at < 0) continue;
    found.push({ at, phrase });
    // The same length, so that the moods can be told back in the listener's order.
    rest = rest.replaceAll(` ${phrase} `, " ".repeat(phrase.length + 2));
  }
  return { moods: found.toSorted((a, b) => a.at - b.at).map(({ phrase }) => phrase), rest };
};

const moodsOf = (phrases: ReadonlyArray<string>) => [
  ...new Set(phrases.flatMap((phrase) => said.get(phrase) ?? [])),
];

/** The words to look for by meaning. A record describes itself with "Midnight", not with "late at night". */
export const describeMoods = (phrases: ReadonlyArray<string>) =>
  [...new Set([...phrases, ...moodsOf(phrases).flatMap(({ titles }) => titles.slice(0, 4))])].join(", ");

/** The styles that lean towards some moods, those that suit most of them first. */
export const stylesFor = (phrases: ReadonlyArray<string>): ReadonlyArray<string> => {
  const counts = new Map<string, number>();
  const moods = moodsOf(phrases);
  for (const tag of moods.flatMap(({ tags }) => tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts]
    .filter(([tag]) => moods.every(({ against }) => !against.includes(tag)))
    .toSorted((a, b) => b[1] - a[1])
    .map(([tag]) => tag);
};

export interface MoodGuess {
  /** What the tags say. Below zero when more speaks against the moods than for them. */
  readonly score: number;
  /** Whether a word in the title fits. That is only a word, so it never counts in the score. */
  readonly isTitled: boolean;
  /** What speaks for the moods, for the listener to weigh. */
  readonly hints: ReadonlyArray<MoodHint>;
  /** The moods that no tags speak for. */
  readonly unknown: ReadonlyArray<string>;
}

const TITLE = 1;
const TAG = 0.7;
const AGAINST = 0.8;
/** Less than this is no hint at all. */
const ENOUGH = 1;

const capital = (word: string) => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`;

/**
 * Guesses whether a record has some moods. A style the listener asked for by
 * name never speaks against it: "late night free jazz" is what they want. One
 * tag alone is no guess at all, also when it leans towards two moods: most
 * soul-jazz is not for late at night.
 */
export const guessMood = (
  release: Release,
  phrases: ReadonlyArray<string>,
  asked: ReadonlyArray<string> = [],
): MoodGuess => {
  const title = new Set(wordsOf(release.title));
  const styles = stylesOf(release).filter((style) => !asked.includes(style));
  const hints = phrases.flatMap((phrase) => {
    const mood = said.get(phrase);
    if (mood === undefined) return [];
    const words = mood.titles.filter((word) => title.has(word));
    const tags = styles.filter((style) => mood.tags.includes(style));
    const isAgainst = styles.some((style) => mood.against.includes(style));
    return [{ phrase, mood, words, tags, isAgainst }];
  });
  // Each word and each tag counts once, however many of the moods it speaks for.
  const words = new Set(hints.flatMap((hint) => hint.words));
  const tags = new Set(hints.flatMap((hint) => hint.tags));
  const against = new Set(hints.flatMap(({ isAgainst, mood }) => (isAgainst ? [mood] : [])));
  const score = tags.size * TAG - against.size * AGAINST;
  const weigh = (hint: (typeof hints)[number]) => hint.tags.length * TAG - (hint.isAgainst ? AGAINST : 0);
  // The tags have to be enough by themselves. A word in the title does not help them.
  const leaning = score < ENOUGH ? [] : hints.filter((hint) => hint.tags.length > 0 && weigh(hint) > 0);
  const seen = [...new Set(leaning.flatMap((hint) => hint.tags))];
  const moods = seen.length < 2 ? [] : leaning.map(({ phrase }) => phrase);
  const [word] =
    score + words.size * TITLE < ENOUGH
      ? []
      : hints.flatMap((hint) => (weigh(hint) + hint.words.length * TITLE > 0 ? hint.words : []));
  // Every mood that is claimed needs a tag of its own among those that are named.
  const named: Array<string> = [];
  for (const hint of leaning) {
    const [first] = hint.tags;
    if (first !== undefined && !hint.tags.some((tag) => named.includes(tag))) named.push(first);
  }
  const told = [...named, ...seen.filter((tag) => !named.includes(tag))].slice(0, Math.max(2, named.length));
  return {
    score,
    isTitled: word !== undefined,
    hints: [
      ...(moods.length === 0 ? [] : [{ _tag: "Tags", moods, tags: told } as const]),
      ...(word === undefined ? [] : [{ _tag: "Title", word: capital(word) } as const]),
    ],
    unknown: phrases.filter((phrase) => !moods.includes(phrase)),
  };
};

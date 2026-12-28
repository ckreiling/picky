import type { Reading } from "@picky/contracts";

import { wordsOf } from "./threads.ts";

// Turns a listener's words into search terms without a model. It knows the
// Discogs names for styles and countries, decades, and how people say no. The
// page shows what it understood, so a miss is visible instead of silent.

const STYLES: ReadonlyArray<string> = [
  "Acid House", "Acid Jazz", "Acoustic", "Afro-Cuban", "Afro-Cuban Jazz", "Afrobeat", "Ambient", "Avantgarde",
  "Avant-garde Jazz", "Balearic", "Ballad", "Batucada", "Big Band", "Big Beat", "Black Metal", "Blues Rock", "Bolero",
  "Boogie", "Boogaloo", "Bossa Nova", "Bop", "Breakbeat", "Calypso", "Chanson", "Chicago Blues", "City Pop",
  "Coldwave", "Compas", "Contemporary", "Contemporary Jazz", "Cool Jazz", "Country Blues", "Country Rock", "Cumbia",
  "Dancehall", "Darkwave", "Deep House", "Delta Blues", "Detroit Techno", "Disco", "Doo Wop", "Downtempo", "Dream Pop",
  "Drone", "Drum n Bass", "Dub", "Dub Techno", "EBM", "Easy Listening", "Electro", "Electroacoustic", "Experimental",
  "Fado", "Field Recording", "Flamenco", "Folk", "Folk Rock", "Free Improvisation", "Free Jazz", "Funk", "Fusion",
  "Garage Rock", "Gospel", "Goth Rock", "Hard Bop", "Hard Rock", "Hardcore", "Heavy Metal", "Highlife", "House", "IDM",
  "Indie Rock", "Industrial", "Italo-Disco", "Jazz-Funk", "Jazz-Rock", "Krautrock", "Latin Jazz", "Leftfield",
  "Lounge", "Lovers Rock", "MPB", "Mambo", "Merengue", "Minimal", "Mod", "Modal", "Modern Classical",
  "Musique Concrète", "Neo Soul", "New Age", "New Wave", "No Wave", "Noise", "Parody", "Post Bop", "Post Rock",
  "Post-Punk", "Power Pop", "Prog Rock", "Psychedelic", "Psychedelic Rock", "Punk", "Ragtime", "Raï", "Reggae",
  "Reggae-Pop", "Rhythm & Blues", "Rocksteady", "Roots Reggae", "Rumba", "Salsa", "Samba", "Shoegaze", "Ska",
  "Smooth Jazz", "Son", "Soukous", "Soul", "Soul-Jazz", "Soundtrack", "Southern Rock", "Space Rock", "Space-Age",
  "Surf", "Swing", "Synth-pop", "Tango", "Techno", "Theme", "Trance", "Trip Hop", "Zouk",
]; // prettier-ignore

const STYLE_ALIASES: Readonly<Record<string, ReadonlyArray<string>>> = {
  "afro beat": ["Afrobeat"],
  cosmic: ["Krautrock", "Space Rock"],
  electronic: ["Ambient", "Experimental", "Synth-pop"],
  "film music": ["Soundtrack"],
  film: ["Soundtrack"],
  "hip hop": ["Instrumental", "Conscious"],
  "italo disco": ["Italo-Disco"],
  jazz: ["Fusion", "Modal", "Hard Bop", "Post Bop", "Soul-Jazz"],
  "jazz fusion": ["Fusion"],
  "kosmische musik": ["Krautrock"],
  kosmische: ["Krautrock"],
  "library music": ["Soundtrack", "Theme"],
  library: ["Soundtrack", "Theme"],
  prog: ["Prog Rock"],
  progressive: ["Prog Rock"],
  psych: ["Psychedelic Rock"],
  soundtracks: ["Soundtrack"],
  "spiritual jazz": ["Modal", "Free Jazz"],
  synth: ["Synth-pop", "Ambient"],
  "world music": ["African", "Folk"],
};

const COUNTRIES: Readonly<Record<string, string>> = {
  american: "US", america: "US", usa: "US", us: "US",
  argentina: "Argentina", argentinian: "Argentina", argentine: "Argentina",
  australia: "Australia", australian: "Australia", austria: "Austria", austrian: "Austria",
  belgian: "Belgium", belgium: "Belgium", brazil: "Brazil", brazilian: "Brazil", brasil: "Brazil",
  britain: "UK", british: "UK", english: "UK", england: "UK", uk: "UK",
  canada: "Canada", canadian: "Canada", colombia: "Colombia", colombian: "Colombia", cuba: "Cuba", cuban: "Cuba",
  czech: "Czechoslovakia", danish: "Denmark", denmark: "Denmark", dutch: "Netherlands", netherlands: "Netherlands",
  ethiopia: "Ethiopia", ethiopian: "Ethiopia", finland: "Finland", finnish: "Finland", france: "France",
  french: "France", german: "Germany", germany: "Germany", ghana: "Ghana", ghanaian: "Ghana", greece: "Greece",
  greek: "Greece", hungarian: "Hungary", hungary: "Hungary", india: "India", indian: "India", israel: "Israel",
  israeli: "Israel", italian: "Italy", italy: "Italy", jamaica: "Jamaica", jamaican: "Jamaica", japan: "Japan",
  japanese: "Japan", kenya: "Kenya", kenyan: "Kenya", mexican: "Mexico", mexico: "Mexico", nigeria: "Nigeria",
  nigerian: "Nigeria", norway: "Norway", norwegian: "Norway", peru: "Peru", peruvian: "Peru", poland: "Poland",
  polish: "Poland", portugal: "Portugal", portuguese: "Portugal", senegal: "Senegal", senegalese: "Senegal",
  "south africa": "South Africa", "south african": "South Africa", spain: "Spain", spanish: "Spain",
  sweden: "Sweden", swedish: "Sweden", swiss: "Switzerland", turkey: "Turkey", turkish: "Turkey",
  venezuela: "Venezuela", venezuelan: "Venezuela",
}; // prettier-ignore

/** Countries that need their capital letters, because the word also means something else. */
const PRONOUN = /\bus\b/g;

const DECADES: Readonly<Record<string, number>> = {
  fifties: 1950, sixties: 1960, seventies: 1970, eighties: 1980, nineties: 1990,
}; // prettier-ignore

const simple = (text: string) =>
  ` ${text
    .toLowerCase()
    .replace(/[-–/]/g, " ")
    .replace(/[^\p{L}\p{N}&\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()} `;

const names = new Map<string, ReadonlyArray<string>>([
  ...STYLES.map((style): [string, ReadonlyArray<string>] => [simple(style).trim(), [style]]),
  ...Object.entries(STYLE_ALIASES),
]);
/** Longest first, so "dub techno" is not read as "dub" and "techno". */
const phrases = [...names.keys(), ...Object.keys(COUNTRIES)].toSorted((a, b) => b.length - a.length);

const unique = <A>(values: ReadonlyArray<A>) => [...new Set(values)];

/** Finds the styles and countries in some words, using each word once. */
const recognise = (text: string) => {
  let rest = simple(text.replace(PRONOUN, " "));
  const styles: Array<string> = [];
  const countries: Array<string> = [];
  for (const phrase of phrases) {
    if (!rest.includes(` ${phrase} `)) continue;
    rest = rest.replaceAll(` ${phrase} `, "  ");
    const country = COUNTRIES[phrase];
    if (country === undefined) styles.push(...(names.get(phrase) ?? []));
    else countries.push(country);
  }
  return { styles: unique(styles), countries: unique(countries), rest };
};

const DECADE =
  /(?:(?<part>early|mid|late)[\s-]+)?(?:the\s+)?['’‘ʼ´`]?(?:(?<century>19|20))?(?<tens>\d)0['’‘ʼ´`]?s\b/gi;
const YEAR = /\b(?:19[2-9]\d|20[0-3]\d)\b(?!['’‘ʼ´`]?s)/g;

const yearsIn = (text: string): Reading["years"] => {
  const spans: Array<{ from: number; to: number }> = [];
  const decade = (start: number, part: string | undefined) => {
    if (part === "early") spans.push({ from: start, to: start + 3 });
    else if (part === "mid") spans.push({ from: start + 3, to: start + 6 });
    else if (part === "late") spans.push({ from: start + 6, to: start + 9 });
    else spans.push({ from: start, to: start + 9 });
  };
  const words = text.toLowerCase();
  for (const { groups } of words.matchAll(DECADE)) {
    const tens = Number(groups?.["tens"]);
    const century = groups?.["century"] === undefined ? (tens <= 2 ? 20 : 19) : Number(groups["century"]);
    decade(century * 100 + tens * 10, groups?.["part"]);
  }
  for (const [word, start] of Object.entries(DECADES)) {
    const found = new RegExp(`(?:(early|mid|late)[\\s-]+)?(?:the\\s+)?${word}\\b`).exec(words);
    if (found !== null) decade(start, found[1]);
  }
  for (const [year] of words.matchAll(YEAR)) {
    spans.push({ from: Number(year), to: Number(year) });
  }
  return spans.length === 0
    ? null
    : { from: Math.min(...spans.map(({ from }) => from)), to: Math.max(...spans.map(({ to }) => to)) };
};

/** Asks for less known records. Takes only the phrase itself: what it is about comes before or after it. */
const DEEP =
  /\b(?:(?:less|lesser)[ -](?:familiar|obvious|known|famous)|obscure|deep(?:er)? cuts?|rare(?! groove)|unknown|no big names|off the beaten (?:track|path))\b/gi;
/** Words that point at nothing by themselves. A direction with only these has nothing to search for. */
const FILLER =
  /^(?:a|an|and|any|albums?|artists?|by|featuring|from|in|music|names?|of|on|ones?|or|picks?|please|records?|some|something|stuff|the|things?|tunes?|with)$/i;

/** The words that can point at something, compared without case or accents. */
export const wordsToFind = (text: string) => wordsOf(text).filter((word) => !FILLER.test(word));

/** How people say what they do not want. No Wave is a style, so its "no" refuses nothing. */
const REFUSAL =
  /\b(?:no more|nothing|not so much|less|fewer|without|avoid|skip|except|not|no(?![\s-]+wave\b))\b(?<what>[^.,;!?]*?)(?=$|[.,;!?]|\b(?:but|more|just|only|please)\b)/gi;

const DECADE_NAME = new RegExp(
  `(?:\\b(?:early|mid|late)[\\s-]+)?(?:the\\s+)?\\b(?:${Object.keys(DECADES).join("|")})\\b`,
  "gi",
);

/** Words that only say something about a time, when there is one. */
const TIME_WORD = /^(?:after|around|before|between|circa|early|era|late|mid|since|till?|to|until)$/;

/** Whether some words say more than styles, places and years, so that they may be a name. */
export const mayBeName = (search: string) => {
  const isDated = yearsIn(search) !== null;
  const timeless = search.replace(DECADE, " ").replace(DECADE_NAME, " ").replace(YEAR, " ");
  return wordsToFind(recognise(timeless).rest).some((word) => !isDated || !TIME_WORD.test(word));
};

/** Reads a direction. The search words leave out what the listener does not want. */
export const readDirection = (text: string): Reading => {
  const deep = new RegExp(DEEP.source, "i").test(text);
  const wanted = text.replace(DEEP, " ");
  const refused = [...wanted.matchAll(REFUSAL)].map(({ groups }) => groups?.["what"] ?? "").join(" . ");
  const words = wanted
    .replace(REFUSAL, " ")
    .replace(
      /\b(?:more|please|just|only|but|especially|anything that|give me|i want|i'd like|this week|tonight|for now)\b/gi,
      " ",
    )
    .replace(/[\s.,;!?]+/g, " ")
    .trim();
  const search = wordsToFind(words).length === 0 ? "" : words;
  const { countries, styles } = recognise(search);
  const no = recognise(refused);
  return {
    search,
    styles: styles.slice(0, 6),
    countries: countries.slice(0, 4),
    years: yearsIn(search),
    avoid: unique([...no.styles, ...no.countries]).filter(
      (name) => !styles.includes(name) && !countries.includes(name),
    ),
    deep,
  };
};

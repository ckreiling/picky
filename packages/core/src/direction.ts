import type { Reading } from "@picky/contracts";

import { recogniseMoods } from "./mood.ts";
import { wordsOf } from "./threads.ts";

// Turns a listener's words into search terms without a model. It knows the
// Discogs names for styles and countries, decades, and how people say no. The
// page shows what it understood, so a miss is visible instead of silent.

const STYLES: ReadonlyArray<string> = [
  "Acid House",
  "Acid Jazz",
  "Acid Rock",
  "Acoustic",
  "Afro-Cuban",
  "Afro-Cuban Jazz",
  "Afrobeat",
  "Alternative Rock",
  "Ambient",
  "Art Rock",
  "Avantgarde",
  "Avant-garde Jazz",
  "Balearic",
  "Ballad",
  "Baroque",
  "Baroque Pop",
  "Batucada",
  "Big Band",
  "Big Beat",
  "Black Metal",
  "Bluegrass",
  "Blues Rock",
  "Bolero",
  "Bollywood",
  "Boogie",
  "Boogaloo",
  "Boom Bap",
  "Bossa Nova",
  "Bop",
  "Breakbeat",
  "Britpop",
  "Broken Beat",
  "Calypso",
  "Cape Jazz",
  "Celtic",
  "Chanson",
  "Charanga",
  "Chicago Blues",
  "Choral",
  "Choro",
  "City Pop",
  "Coldwave",
  "Compas",
  "Contemporary",
  "Contemporary Jazz",
  "Contemporary R&B",
  "Cool Jazz",
  "Country Blues",
  "Country Rock",
  "Cumbia",
  "Dancehall",
  "Dark Ambient",
  "Darkwave",
  "Death Metal",
  "Deep House",
  "Delta Blues",
  "Descarga",
  "Desert Blues",
  "Disco",
  "Dixieland",
  "Doo Wop",
  "Doom Metal",
  "Downtempo",
  "Dream Pop",
  "Drone",
  "Drum n Bass",
  "Dub",
  "Dub Poetry",
  "Dub Techno",
  "Dubstep",
  "EBM",
  "Easy Listening",
  "Electric Blues",
  "Electro",
  "Electroacoustic",
  "Enka",
  "Ethereal",
  "Exotica",
  "Experimental",
  "Fado",
  "Field Recording",
  "Flamenco",
  "Folk",
  "Folk Rock",
  "Forró",
  "Free Funk",
  "Free Improvisation",
  "Free Jazz",
  "Funk",
  "Fusion",
  "Future Jazz",
  "Gamelan",
  "Garage House",
  "Garage Rock",
  "Go-Go",
  "Gospel",
  "Goth Rock",
  "Group Sounds",
  "Grunge",
  "Guaguancó",
  "Gypsy Jazz",
  "Hard Bop",
  "Hard Rock",
  "Hardcore",
  "Heavy Metal",
  "Hi NRG",
  "Highlife",
  "Hindustani",
  "Hiplife",
  "House",
  "Huayno",
  "IDM",
  "Indian Classical",
  "Indie Pop",
  "Indie Rock",
  "Industrial",
  "Italo-Disco",
  "Italo House",
  "J-pop",
  "Jangle Pop",
  "Jazz-Funk",
  "Jazz-Rock",
  "Jazzdance",
  "Jazzy Hip-Hop",
  "Jungle",
  "Kayōkyoku",
  "Krautrock",
  "Latin Jazz",
  "Laïkó",
  "Leftfield",
  "Lounge",
  "Lovers Rock",
  "MPB",
  "Mambo",
  "Mariachi",
  "Math Rock",
  "Mbalax",
  "Mento",
  "Merengue",
  "Minimal",
  "Minimal Techno",
  "Mod",
  "Modal",
  "Modern Classical",
  "Morna",
  "Musique Concrète",
  "Neo Soul",
  "Neo-Classical",
  "Neofolk",
  "New Age",
  "New Beat",
  "New Wave",
  "No Wave",
  "Noise",
  "Noise Rock",
  "Nu-Disco",
  "Opera",
  "P.Funk",
  "Pachanga",
  "Parody",
  "Pop Rock",
  "Post Bop",
  "Post Rock",
  "Post-Punk",
  "Power Pop",
  "Prog Rock",
  "Psychedelic",
  "Psychedelic Rock",
  "Punk",
  "Ragtime",
  "Raï",
  "Rebetiko",
  "Reggae",
  "Reggae-Pop",
  "Rhythm & Blues",
  "Rock & Roll",
  "Rockabilly",
  "Rocksteady",
  "Roots Reggae",
  "Rumba",
  "Salsa",
  "Samba",
  "Schlager",
  "Shoegaze",
  "Ska",
  "Sludge Metal",
  "Smooth Jazz",
  "Soca",
  "Soft Rock",
  "Son",
  "Son Montuno",
  "Soukous",
  "Soul",
  "Soul-Jazz",
  "Sound Art",
  "Soundtrack",
  "Southern Rock",
  "Space Rock",
  "Space-Age",
  "Spiritual Jazz",
  "Spoken Word",
  "Stoner Rock",
  "Surf",
  "Swing",
  "Swingbeat",
  "Synth-pop",
  "Synthwave",
  "Tango",
  "Tech House",
  "Techno",
  "Theme",
  "Trance",
  "Trip Hop",
  "UK Garage",
  "Yé-Yé",
  "Zouk",
];

/** Other words for styles. */
const STYLE_ALIASES: Readonly<Record<string, ReadonlyArray<string>>> = {
  "afro beat": ["Afrobeat"],
  aor: ["AOR"],
  ballads: ["Ballad"],
  "bossa nova": ["Bossa Nova", "Bossanova"],
  bossa: ["Bossa Nova", "Bossanova"],
  bossanova: ["Bossa Nova", "Bossanova"],
  cosmic: ["Krautrock", "Space Rock"],
  "detroit techno": ["Techno"],
  "film music": ["Soundtrack"],
  film: ["Soundtrack"],
  "gypsy swing": ["Gypsy Jazz"],
  "italo disco": ["Italo-Disco"],
  "jazz fusion": ["Fusion"],
  "kosmische musik": ["Krautrock"],
  kosmische: ["Krautrock"],
  "library music": ["Soundtrack", "Theme"],
  library: ["Soundtrack", "Theme"],
  "p funk": ["P.Funk"],
  prog: ["Prog Rock"],
  progressive: ["Prog Rock"],
  psych: ["Psychedelic Rock"],
  "rare groove": ["Funk", "Soul", "Jazz-Funk"],
  soundtracks: ["Soundtrack"],
  synth: ["Synth-pop", "Ambient"],
  "yacht rock": ["AOR", "Soft Rock"],
};

/** Genres, for who asks for no style in particular. Rock and pop are left out: they are in too many names. */
const GENRES: Readonly<Record<string, string>> = {
  blues: "Blues",
  classical: "Classical",
  electronic: "Electronic",
  electronica: "Electronic",
  "hip hop": "Hip Hop",
  jazz: "Jazz",
  latin: "Latin",
  "world music": "Folk, World, & Country",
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
    // The end of a part, so that "dub, jazz" is two things and "dub jazz" is one.
    .replace(/[,;](?!\d)|[.:!?]+(?=\s|$)/g, " | ")
    .replace(/[^\p{L}\p{N}&|\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()} `;

const styleNames = new Map<string, ReadonlyArray<string>>([
  ...STYLES.map((style): [string, ReadonlyArray<string>] => [simple(style).trim(), [style]]),
  ...Object.entries(STYLE_ALIASES),
]);
const names = new Map([
  // "Modal jazz" is one style, not modal records and all of jazz.
  ...[...styleNames].map(([name, styles]): [string, ReadonlyArray<string>] => [`${name} jazz`, styles]),
  ...styleNames,
]);
/** Longest first, so "dub techno" is not read as "dub" and "techno". */
const phrases = [...names.keys(), ...Object.keys(GENRES), ...Object.keys(COUNTRIES)].toSorted(
  (a, b) => b.length - a.length,
);

const unique = <A>(values: ReadonlyArray<A>) => [...new Set(values)];

/** Finds the styles, genres and countries in some words, using each word once. */
const recognise = (text: string) => {
  let rest = simple(text.replace(PRONOUN, " "));
  const styles: Array<string> = [];
  const genres: Array<string> = [];
  const countries: Array<string> = [];
  for (const phrase of phrases) {
    if (!rest.includes(` ${phrase} `)) continue;
    rest = rest.replaceAll(` ${phrase} `, "  ");
    const country = COUNTRIES[phrase];
    const genre = GENRES[phrase];
    if (country !== undefined) countries.push(country);
    else if (genre !== undefined) genres.push(genre);
    else styles.push(...(names.get(phrase) ?? []));
  }
  return { styles: unique(styles), genres: unique(genres), countries: unique(countries), rest };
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
  /^(?:a|an|and|any|albums?|artists?|bit|by|featuring|feel(?:ing)?|for|from|in|kind|listening|mood|music|names?|of|on|ones?|or|picks?|please|really|records?|some|something|sort|sounds?|stuff|the|things?|tunes?|very|vibes?|with)$/i;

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

/** The words that are no style, place, year or mood. They may be a name, or what a record is about. */
export const leftToFind = (search: string): ReadonlyArray<string> => {
  const isDated = yearsIn(search) !== null;
  const timeless = search.replace(DECADE, " ").replace(DECADE_NAME, " ").replace(YEAR, " ");
  return wordsToFind(recogniseMoods(recognise(timeless).rest).rest).filter(
    (word) => !isDated || !TIME_WORD.test(word),
  );
};

/** Words that mean little, but not in a title such as "Kind of Blue". */
const VAGUE = /^(?:bit|feel(?:ing)?|kind|mood|sort|sounds?|things?|vibes?)$/i;

/**
 * The words that a name has to have. One word that is left of a phrase such as
 * "kind of blue" is not the name of anything, so then all of them count.
 */
export const nameToFind = (search: string): ReadonlyArray<string> => {
  if (leftToFind(search).length === 0) return [];
  const words = wordsToFind(search);
  const all = wordsOf(search);
  return words.length === 1 && all.some((word) => VAGUE.test(word)) ? all : words;
};

/** Reads a direction. The search words leave out what the listener does not want. */
export const readDirection = (text: string): Reading => {
  const deep = new RegExp(DEEP.source, "i").test(text);
  const wanted = text.replace(DEEP, " ");
  const refused = [...wanted.matchAll(REFUSAL)].map(({ groups }) => groups?.["what"] ?? "").join(" . ");
  const parts = wanted
    .replace(REFUSAL, " ")
    .replace(
      /\b(?:more|please|just|only|but|especially|anything that|give me|i want|i'd like|this week|tonight|for now)\b/gi,
      " ",
    )
    .trim();
  const words = parts.replace(/[\s.,;!?]+/g, " ").trim();
  const search = wordsToFind(words).length === 0 ? "" : words;
  const { countries, genres, rest, styles } = recognise(search === "" ? "" : parts);
  const no = recognise(refused);
  return {
    search,
    styles: styles.slice(0, 6),
    genres: genres.slice(0, 3),
    countries: countries.slice(0, 4),
    years: yearsIn(search),
    moods: recogniseMoods(rest).moods.slice(0, 4),
    avoid: unique([...no.styles, ...no.genres, ...no.countries]).filter(
      (name) => ![...styles, ...genres, ...countries].includes(name),
    ),
    deep,
  };
};

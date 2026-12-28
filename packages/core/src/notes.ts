import type { AlbumKey, Release } from "@picky/contracts";

import { describeQuery, type SearchPath } from "./plan.ts";
import type { Judgement, Listener } from "./taste.ts";
import { instrumentOf, isVarious, nameKeyOf, playerIdOf, playersOf, stylesOf } from "./threads.ts";

// Notes are written from facts, by rules. A note never says how a record
// sounds, because nothing here has heard it, and it only names a connection
// that is in the credits, the label or the styles of both records.

export interface Note {
  readonly note: string;
  readonly evidence: ReadonlyArray<string>;
  /** The liked albums the note relies on. */
  readonly seeds: ReadonlyArray<AlbumKey>;
}

const list = (words: ReadonlyArray<string>) =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** Picks one of several ways to say something. The same record always gets the same one. */
const choose = (release: Release, ways: readonly [string, ...ReadonlyArray<string>]) =>
  ways[release.source.releaseId % ways.length] ?? ways[0];

/** Names three styles at most, with the ones the listener asked for first. */
const filedUnder = (release: Release, asked: ReadonlyArray<string> = []) => {
  const all = stylesOf(release);
  const styles = [...new Set([...all.filter((style) => asked.includes(style)), ...all])].slice(0, 3);
  return styles.length === 0 ? "" : `filed under ${list(styles)}`;
};

const placeName = (country: string) =>
  /^(?:US|UK|USSR|Netherlands|Philippines)$/.test(country) ? `the ${country}` : country;

const pressing = ({ country, year }: Release) => {
  if (country === null) return year === null ? "" : `${year} pressing`;
  const from = `pressing from ${placeName(country)}`;
  return year === null ? from : `${year} ${from}`;
};

const sentence = (...parts: ReadonlyArray<string>) => {
  const text = parts.filter((part) => part !== "").join(", ");
  return text === "" ? "" : `${text.slice(0, 1).toUpperCase()}${text.slice(1)}.`;
};

const join = (...sentences: ReadonlyArray<string>) => sentences.filter((text) => text !== "").join(" ");

const by = (release: Release) => (isVarious(release) ? "a compilation" : `a record by ${release.artist}`);

const sameArtist = (a: Release, b: Release) =>
  !isVarious(a) && nameKeyOf({ artist: a.artist, title: "" }) === nameKeyOf({ artist: b.artist, title: "" });

interface Connection extends Note {
  readonly strength: number;
}

/** The strongest thing this record truly shares with one the listener liked. */
const connect = (release: Release, albumKey: AlbumKey, liked: Release): Connection | undefined => {
  const seeds = [albumKey];
  const here = new Map(playersOf(release).map((credit) => [credit.artistId, credit]));
  const shared = playersOf(liked).filter(({ artistId }) => here.has(artistId));
  const evidence = [`You liked ${liked.title} by ${liked.artist}`];
  if (sameArtist(release, liked)) {
    const gap = release.year !== null && liked.year !== null ? release.year - liked.year : 0;
    const when =
      gap === 0
        ? ""
        : `, in a pressing ${Math.abs(gap)} ${Math.abs(gap) === 1 ? "year" : "years"} ${gap > 0 ? "newer" : "older"}`;
    return {
      strength: 5,
      seeds,
      note: join(
        `You liked ${liked.title}. This is another one by ${release.artist}${when}.`,
        sentence(filedUnder(release)),
      ),
      evidence: [...evidence, `Same artist: ${release.artist}`],
    };
  }
  const [first] = shared;
  if (first !== undefined) {
    const named = shared.slice(0, 2).map((credit) => `${credit.name} (${instrumentOf(credit)})`);
    const both = shared.length > 1;
    return {
      strength: 6 + Math.min(shared.length, 4),
      seeds,
      note: join(
        choose(release, [
          `You liked ${liked.title}. ${list(named)} ${both ? "are" : "is"} credited there and here, this time on ${by(release)}.`,
          `Follow the players: ${list(named)} from ${liked.title}, which you liked, ${both ? "turn" : "turns"} up on this one too.`,
        ]),
        sentence(filedUnder(release)),
      ),
      evidence: [
        ...evidence,
        ...shared.slice(0, 4).map((credit) => {
          const tracks = here.get(credit.artistId)?.tracks;
          const role = here.get(credit.artistId)?.role ?? credit.role;
          return `Credited on both: ${credit.name}, here for ${role}${tracks ? ` on ${tracks}` : ""}`;
        }),
      ],
    };
  }
  const styles = stylesOf(release).filter((style) => stylesOf(liked).includes(style));
  if (release.label !== null && release.label === liked.label) {
    return {
      strength: 4,
      seeds,
      note: join(
        choose(release, [
          `${release.label} put out ${liked.title}, which you liked. Here is another record from the label.`,
          `You liked ${liked.title} on ${release.label}. Same label, different artist.`,
        ]),
        sentence(pressing(release), filedUnder(release)),
      ),
      evidence: [
        ...evidence,
        `Same label: ${release.label}`,
        ...(styles.length > 0 ? [`Shared styles: ${styles.join(", ")}`] : []),
      ],
    };
  }
  if (styles.length === 0) return undefined;
  const sameCountry = release.country !== null && release.country === liked.country;
  const other = stylesOf(release).filter((style) => !styles.includes(style));
  const twist = other.length > 0 ? ` This one is also filed under ${list(other.slice(0, 2))}.` : "";
  return {
    strength: 1 + Math.min(styles.length, 3) * 0.6 + (sameCountry ? 0.8 : 0),
    seeds,
    note:
      sameCountry && release.country !== null
        ? choose(release, [
            `You liked ${liked.title}. This is another ${list(styles.slice(0, 2))} record pressed in ${placeName(release.country)}.${twist}`,
            `Next to ${liked.title}, which you liked: ${list(styles.slice(0, 2))} again, and also a ${release.country} pressing.${twist}`,
          ])
        : release.country === null
          ? `You liked ${liked.title}. This one shares its ${list(styles.slice(0, 2))}.${twist}`
          : `From ${liked.title}, which you liked, to ${placeName(release.country)}: ${list(styles.slice(0, 2))} on a pressing from somewhere else.${twist}`,
    evidence: [
      ...evidence,
      `Shared styles: ${styles.join(", ")}`,
      ...(sameCountry && release.country !== null ? [`Both pressed in ${placeName(release.country)}`] : []),
    ],
  };
};

const strongest = (release: Release, listener: Listener): Connection | undefined =>
  listener.votes
    .filter(({ verdict }) => verdict === "like")
    .map((liked) => connect(release, liked.albumKey, liked.release))
    .filter((found) => found !== undefined)
    // The votes are newest first, and sorting keeps that order for equal strength.
    .toSorted((a, b) => b.strength - a.strength)[0];

const quote = (text: string) => `“${text.length > 80 ? `${text.slice(0, 77).trimEnd()}…` : text}”`;

const asked = (release: Release, path: SearchPath, listener: Listener, judgement: Judgement): Note => {
  if (path.thread !== undefined) {
    const { kind, name } = path.thread;
    const credit = playersOf(release).find(
      ({ artistId }) => artistId === playerIdOf(path.thread ?? { id: "", kind, name }),
    );
    const reason =
      kind === "player" && credit !== undefined
        ? `${name} is credited here for ${instrumentOf(credit)}, on ${by(release)}.`
        : kind === "label"
          ? `This is a ${pressing(release) || "record"} on the label.`
          : kind === "artist"
            ? "Here is another one."
            : sentence(pressing(release), filedUnder(release));
    return {
      note: join(`You asked for more ${name}.`, reason),
      evidence: [
        `You follow: ${name}`,
        ...(credit === undefined
          ? []
          : [`Credit: ${credit.name}, ${credit.role}${credit.tracks ? ` on ${credit.tracks}` : ""}`]),
      ],
      seeds: [],
    };
  }
  const { direction } = listener;
  const text = direction === null ? path.query.text : direction.text;
  const matched = [
    ...stylesOf(release).filter((style) => direction?.reading.styles.includes(style)),
    ...(release.country !== null && direction?.reading.countries.includes(release.country)
      ? [release.country]
      : []),
  ];
  return {
    note: judgement.isAsked(release)
      ? join(
          `You asked for ${quote(text)}.`,
          sentence(pressing(release), filedUnder(release, direction?.reading.styles)),
        )
      : join(
          `The catalog puts this near ${quote(text)}, though its tags do not say so outright.`,
          sentence(pressing(release), filedUnder(release)),
        ),
    evidence: [`Your direction: ${text}`, ...(matched.length > 0 ? [`Matches: ${matched.join(", ")}`] : [])],
    seeds: [],
  };
};

/** Says why a record is in the crate, from facts about it and the listener's likes. */
export const writeNote = (
  release: Release,
  path: SearchPath,
  listener: Listener,
  judgement: Judgement,
): Note => {
  const connection = strongest(release, listener);
  const found = `Found by looking for: ${describeQuery(path.query)}`;
  const withPath = ({ evidence, note, seeds }: Note): Note => ({
    note,
    seeds,
    evidence: [...evidence, found],
  });
  switch (path.lane) {
    case "asked": {
      const note = asked(release, path, listener, judgement);
      // A shared player is worth a mention whatever the listener asked for.
      return connection !== undefined && connection.strength >= 6 && path.thread === undefined
        ? withPath({
            note: join(note.note, connection.note),
            evidence: [...note.evidence, ...connection.evidence],
            seeds: connection.seeds,
          })
        : withPath(note);
    }
    case "close":
      if (connection !== undefined) return withPath(connection);
      break;
    case "side-step":
      if (path.thread !== undefined) {
        return withPath({
          note: join(
            `Exploring around ${path.thread.name}.`,
            sentence(pressing(release), filedUnder(release)),
          ),
          evidence: [`You asked to explore: ${path.thread.name}`],
          seeds: [],
        });
      }
      if (connection !== undefined) {
        return withPath({ ...connection, note: `A side step. ${connection.note}` });
      }
      break;
    case "wildcard":
      return withPath({
        note: join(
          choose(release, [
            "Nothing you have liked points here, and that is the idea.",
            "A wildcard, to see if the door is open.",
            "Far from your likes on purpose.",
          ]),
          sentence(pressing(release), filedUnder(release)),
        ),
        evidence: ["A wildcard: none of your likes led here"],
        seeds: [],
      });
    case "start":
      break;
  }
  return withPath({
    note: join(
      choose(release, [
        "Somewhere to begin, before I know your taste.",
        "An opening question, not a verdict on you.",
        "One of a few doors to try first.",
      ]),
      sentence(pressing(release), filedUnder(release)),
      "Like it or pass, and the next picks will follow.",
    ),
    evidence: ["Picked to learn your taste, not from it"],
    seeds: [],
  });
};

import {
  AlbumKey,
  type Answer,
  type Crate,
  type Direction,
  type EarlierDirection,
  type Like,
  PickyRpcs,
  type Reading,
  ReleaseId,
  type Sleeve,
  type Stance,
  type Taste,
  type Thread,
  type Vote,
  VoteId,
} from "@picky/contracts";
import { DateTime, Effect, Layer } from "effect";
import { RpcTest } from "effect/rpc";

import { Api } from "../src/services/api.ts";

export const at = DateTime.makeUnsafe("2026-01-01T00:00:00Z");

export const sleeveOf = (id: number, title: string): Sleeve => ({
  albumKey: AlbumKey.make(`discogs/release/${id}`),
  release: {
    source: { _tag: "Discogs", releaseId: ReleaseId.make(id), masterId: null },
    artist: "Null Island",
    title,
    year: 1979,
    country: "France",
    label: null,
    catalogNumber: null,
    pressing: null,
    genres: [],
    styles: ["Dub"],
    coverUrl: null,
    videos: [
      { youtubeId: "aaaaaaaaaaa", title: "Side A", seconds: 61 },
      { youtubeId: "bbbbbbbbbbb", title: "Side B", seconds: null },
    ],
    credits: [],
    leaders: [],
  },
  note: `A note about ${title}.`,
  evidence: ["Style: Dub"],
  lane: "start",
});

const sleeves = [sleeveOf(1, "First"), sleeveOf(2, "Second")];
const dub = { id: "style:dub", kind: "style", name: "Dub" } as const;

export const drummer = { id: "player:7", kind: "player", name: "Ada Null" } as const;

/** A direction in which Picky recognised nothing. */
export const noReading: Reading = {
  search: "",
  styles: [],
  genres: [],
  moods: [],
  countries: [],
  years: null,
  avoid: [],
  deep: false,
};

const second: Answer = {
  albumKey: AlbumKey.make("discogs/release/2"),
  artist: "Null Island",
  title: "Second",
  match: { facts: ["Soundtrack"], found: null, guesses: [], unheard: [], byMeaning: false },
};

const trailsAt = (stance: Stance): Crate["trails"] => [
  { thread: dub, stance, role: null, liked: [] },
  { thread: drummer, stance: "auto", role: "drums", liked: ["Zeroth", "Minus One"] },
];

export const crateAt = (position: number, changes: Partial<Crate> = {}): Crate => ({
  mode: "live",
  sleeve: sleeves[position] ?? null,
  trails: trailsAt("auto"),
  next: null,
  steering: {
    following: [],
    currentFits: false,
    nextFits: false,
    waiting: 0,
    match: null,
    answers: [],
    hasMeaning: false,
  },
  ahead: sleeves.slice(position + 1).map(() => "open" as const),
  remaining: sleeves.length - position,
  total: sleeves.length,
  direction: null,
  dig: { digging: false, last: null, progress: null, nextTryAt: null },
  ...changes,
});

/** A service in memory behind the real RPC client, so each call is encoded and decoded. */
export const FakeService = Layer.effect(
  Api,
  Effect.gen(function* () {
    const votes: Array<Vote> = [];
    let stance: Stance = "auto";
    let direction: Direction | null = null;
    let earlier: ReadonlyArray<EarlierDirection> = [];
    let owned = 0;
    let aside = 0;
    const count = (verdict: Vote["verdict"]) => votes.filter((vote) => vote.verdict === verdict).length;
    const likes = (): ReadonlyArray<Like> =>
      votes.flatMap(({ verdict, voteId }, position) => {
        const sleeve = sleeves[position];
        return verdict === "like" && sleeve !== undefined ? [{ voteId, likedAt: at, sleeve }] : [];
      });
    const thread = (): Thread => ({ thread: dub, stance, liked: 1, passed: 0, owned: 0, albums: ["First"] });
    const taste = (): Taste => ({
      mode: "live",
      threads: [thread()],
      direction,
      earlier: earlier.filter(({ text }) => text !== direction?.text),
      owned,
      liked: count("like"),
      passed: count("pass"),
    });
    return yield* RpcTest.makeClient(PickyRpcs).pipe(
      Effect.provide(
        PickyRpcs.toLayer({
          openCrate: () =>
            Effect.sync(() => {
              const position = votes.length + aside;
              const next = sleeves[position + 1]?.release;
              return crateAt(position, {
                direction,
                trails: trailsAt(stance),
                next:
                  next === undefined
                    ? null
                    : { albumKey: second.albumKey, artist: next.artist, title: next.title, coverUrl: null },
                steering: {
                  following: stance === "more" ? [{ thread: dub, here: position === 0, waiting: 0 }] : [],
                  // Only the second record is what a direction asks for.
                  currentFits: position === 1,
                  nextFits: position === 0,
                  waiting: position === 0 ? 1 : 0,
                  match:
                    position === 1
                      ? { facts: ["Soundtrack"], found: null, guesses: [], unheard: [], byMeaning: false }
                      : null,
                  answers: position === 0 && direction !== null && next !== undefined ? [second] : [],
                  hasMeaning: false,
                },
              });
            }),
          voteHistory: () =>
            Effect.sync(() => ({
              liked: count("like"),
              passed: count("pass"),
              recent: votes.toReversed(),
            })),
          castVote: ({ albumKey, verdict }) =>
            Effect.sync(() => {
              const vote: Vote = {
                voteId: VoteId.make(votes.length + 1),
                albumKey,
                artist: "Null Island",
                title: sleeves[votes.length]?.release.title ?? "",
                verdict,
                castAt: at,
              };
              votes.push(vote);
              return vote;
            }),
          undoVote: () => Effect.sync(() => ({ albumKey: votes.pop()?.albumKey ?? AlbumKey.make("none") })),
          setAside: ({ albumKey }) =>
            Effect.sync(() => {
              aside += 1;
              return { albumKey };
            }),
          listLikes: () => Effect.sync(() => ({ mode: "live" as const, likes: likes().toReversed() })),
          readTaste: () => Effect.sync(taste),
          setThread: (change) =>
            Effect.sync(() => {
              const before = stance;
              ({ stance } = change);
              return { ...change, before };
            }),
          steerDig: ({ scope, text, votesLeft }) =>
            Effect.sync(() => {
              const before = direction;
              if (text !== null) {
                earlier = [{ text, scope }, ...earlier.filter((other) => other.text !== text)];
              }
              direction =
                text === null
                  ? null
                  : {
                      text,
                      scope,
                      reading: {
                        search: text,
                        styles: ["Soundtrack"],
                        genres: [],
                        moods: [],
                        countries: ["Italy"],
                        years: null,
                        avoid: ["Disco"],
                        deep: false,
                      },
                      votesLeft: scope === "crate" ? (votesLeft ?? 12) : null,
                    };
              return { direction, before };
            }),
          digNow: () => Effect.succeed({ remaining: 0, report: null }),
          importCollection: ({ csv }) =>
            Effect.sync(() => {
              owned = csv.split("\n").length - 1;
              return { owned, skippedRows: 0 };
            }),
          forgetCollection: () =>
            Effect.sync(() => {
              const forgotten = owned;
              owned = 0;
              return { forgotten };
            }),
          searchCatalog: () => Effect.die("not expected"),
          lookUpRelease: () => Effect.die("not expected"),
          askAgent: () => Effect.die("not expected"),
          serviceStatus: () => Effect.die("not expected"),
        }),
      ),
    );
  }),
);

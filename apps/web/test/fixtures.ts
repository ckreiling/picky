import {
  AlbumKey,
  type Crate,
  type Direction,
  type Like,
  PickyRpcs,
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
  },
  note: `A note about ${title}.`,
  evidence: ["Style: Dub"],
  lane: "start",
});

const sleeves = [sleeveOf(1, "First"), sleeveOf(2, "Second")];
const dub = { id: "style:dub", kind: "style", name: "Dub" } as const;

export const crateAt = (position: number, changes: Partial<Crate> = {}): Crate => ({
  mode: "live",
  sleeve: sleeves[position] ?? null,
  threads: [{ thread: dub, stance: "auto" }],
  nextCoverUrl: null,
  remaining: sleeves.length - position,
  total: sleeves.length,
  direction: null,
  dig: { digging: false, last: null, nextTryAt: null },
  ...changes,
});

/** A service in memory behind the real RPC client, so each call is encoded and decoded. */
export const FakeService = Layer.effect(
  Api,
  Effect.gen(function* () {
    const votes: Array<Vote> = [];
    let stance: Stance = "auto";
    let direction: Direction | null = null;
    let owned = 0;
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
      owned,
      liked: count("like"),
      passed: count("pass"),
    });
    return yield* RpcTest.makeClient(PickyRpcs).pipe(
      Effect.provide(
        PickyRpcs.toLayer({
          openCrate: () =>
            Effect.sync(() => crateAt(votes.length, { direction, threads: [{ thread: dub, stance }] })),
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
          listLikes: () => Effect.sync(() => ({ mode: "live" as const, likes: likes().toReversed() })),
          readTaste: () => Effect.sync(taste),
          setThread: (change) =>
            Effect.sync(() => {
              ({ stance } = change);
              return change;
            }),
          steerDig: ({ scope, text }) =>
            Effect.sync(() => {
              direction =
                text === null
                  ? null
                  : {
                      text,
                      scope,
                      reading: {
                        search: text,
                        styles: ["Soundtrack"],
                        countries: ["Italy"],
                        years: null,
                        avoid: ["Disco"],
                        deep: false,
                      },
                      votesLeft: scope === "crate" ? 12 : null,
                    };
              return { direction };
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

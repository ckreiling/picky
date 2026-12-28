import { assert, describe, it, layer } from "@effect/vitest";
import {
  AlbumKey,
  type Crate,
  PickyRpcs,
  ReleaseId,
  type Sleeve,
  SleeveNotCurrent,
  StorageFailed,
  type Vote,
  VoteId,
} from "@picky/contracts";
import { DateTime, Effect, Layer } from "effect";
import { RpcTest } from "effect/rpc";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { CastVote } from "../src/commands/cast-vote.ts";
import { UndoVote } from "../src/commands/undo-vote.ts";
import { Api } from "../src/services/api.ts";
import { CratePage, CratePageNoDeps } from "../src/views/crate-page.ts";

const sleeveOf = (id: number, title: string): Sleeve => ({
  albumKey: AlbumKey.make(`fixture/${id}`),
  release: {
    source: { _tag: "Fixture", releaseId: ReleaseId.make(id) },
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
  },
  note: "A note.",
  evidence: ["Style: Dub"],
});

const sleeves = [sleeveOf(1, "First"), sleeveOf(2, "Second")];

const crateAt = (position: number): Crate => ({
  mode: "fixture",
  sleeve: sleeves[position] ?? null,
  remaining: sleeves.length - position,
  total: sleeves.length,
});

const like = HtmlLocator.role("button", { name: "Like" });
const undo = HtmlLocator.role("button", { name: "Undo the last vote" });
const heading = (name: string) => HtmlLocator.role("heading", { name });
const earlierVote: Vote = {
  voteId: VoteId.make(1),
  albumKey: AlbumKey.make("fixture/1"),
  artist: "Null Island",
  title: "First",
  verdict: "like",
  castAt: DateTime.makeUnsafe("2026-01-01T00:00:00Z"),
};
const noVotes = { liked: 0, passed: 0, recent: [] };

describe("CratePage, without a service", () => {
  it.effect("offers no vote until it knows the record", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CratePageNoDeps, {});
      s.keepPending("crate").keepPending("history");
      s.fireDocument("keydown", { key: "ArrowRight" });
      assert.deepStrictEqual(s.pending, []);
      s.loaded("crate", crateAt(0)).loaded("history", noVotes);
      s.expect(heading("First")).toExist().expect(like).toBeEnabled().expect(undo).toBeDisabled();
    }),
  );

  it.effect("says why a vote was refused, and lets the listener try again", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CratePageNoDeps, {});
      s.loaded("crate", crateAt(0)).loaded("history", noVotes);
      s.click(like).expectExact(CastVote).expect(like).toBeDisabled();
      const refusal = new SleeveNotCurrent({ albumKey: AlbumKey.make("fixture/1") });
      s.fail(CastVote, refusal)
        .expect(HtmlLocator.role("alert"))
        .toHaveText(refusal.message)
        .expect(like)
        .toBeEnabled();
    }),
  );

  it.effect("holds every key and button back while a vote or an undo is on its way", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CratePageNoDeps, {});
      s.loaded("crate", crateAt(1)).loaded("history", { liked: 1, passed: 0, recent: [earlierVote] });
      s.click(like);
      for (const key of ["u", "ArrowLeft", "ArrowRight"]) {
        s.keepPending(CastVote).fireDocument("keydown", { key });
      }
      assert.strictEqual(s.pending.length, 1);
      s.fail(CastVote, new StorageFailed({ operation: "save the vote" }));

      s.click(undo);
      for (const key of ["ArrowLeft", "u"]) s.keepPending(UndoVote).fireDocument("keydown", { key });
      assert.strictEqual(s.pending.length, 1);
      s.fail(UndoVote, new StorageFailed({ operation: "undo the vote" }))
        .expect(like)
        .toBeEnabled();
    }),
  );

  it.effect("says so when the votes cannot be loaded, instead of showing none", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CratePageNoDeps, {});
      s.loaded("crate", crateAt(0)).loadFailed("history", new StorageFailed({ operation: "read the votes" }));
      s.expect(HtmlLocator.role("alert")).toExist().expect(Locator.text("Likes unavailable")).toExist();
      s.expect(Locator.text("0 liked")).toBeAbsent().expect(like).toBeEnabled();
    }),
  );

  it.effect("tells a finished crate from an empty one", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CratePageNoDeps, {});
      s.loaded("crate", crateAt(2)).loaded("history", noVotes).expect(heading("That's the crate.")).toExist();
      s.loaded("crate", { mode: "live", sleeve: null, remaining: 0, total: 0 })
        .expect(heading("The crate is empty."))
        .toExist();
    }),
  );
});

/** A service in memory behind the real RPC client, so each call is encoded and decoded. */
const FakeService = Layer.effect(
  Api,
  Effect.gen(function* () {
    const votes: Array<Vote> = [];
    return yield* RpcTest.makeClient(PickyRpcs).pipe(
      Effect.provide(
        PickyRpcs.toLayer({
          openCrate: () => Effect.sync(() => crateAt(votes.length)),
          voteHistory: () =>
            Effect.sync(() => ({
              liked: votes.filter(({ verdict }) => verdict === "like").length,
              passed: votes.filter(({ verdict }) => verdict === "pass").length,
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
                castAt: DateTime.makeUnsafe("2026-01-01T00:00:00Z"),
              };
              votes.push(vote);
              return vote;
            }),
          undoVote: () =>
            Effect.sync(() => ({ albumKey: votes.pop()?.albumKey ?? AlbumKey.make("fixture/none") })),
          searchCatalog: () => Effect.die("not expected"),
          lookUpRelease: () => Effect.die("not expected"),
          askAgent: () => Effect.die("not expected"),
          serviceStatus: () => Effect.die("not expected"),
        }),
      ),
    );
  }),
);

layer(FakeService.pipe(Layer.provideMerge(TestHost.layer())), { buildPerTest: true })(
  "CratePage, with a service",
  (it) => {
    it.effect("likes with a key, passes with a click and undoes", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CratePage, {});
        yield* play.expect(heading("First")).toExist();
        yield* play.press("ArrowRight");
        yield* play.expect(heading("Second")).toExist();
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Liked First.");
        yield* play.click(HtmlLocator.role("button", { name: "Pass" }));
        yield* play.expect(heading("That's the crate.")).toExist();
        yield* play.click(undo);
        yield* play.expect(heading("Second")).toExist();
        yield* play.expect(Locator.text("1 liked")).toExist();
      }),
    );

    it.effect("shows the evidence behind the note on request", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CratePage, {});
        yield* play.expect(Locator.text("Style: Dub")).toBeAbsent();
        yield* play.click(HtmlLocator.role("button", { name: "Why this record" }));
        yield* play.expect(Locator.text("Style: Dub")).toExist();
      }),
    );
  },
);

import { assert, describe, it } from "@effect/vitest";
import * as Contracts from "@picky/contracts";
import { albumKeyOf, PickyRpcs, ReleaseId, searchCatalog } from "@picky/contracts";
import { Effect, Schema } from "effect";

import { FixtureCatalog, fixtureSleeves, ReleaseCatalog } from "../src/index.ts";

const pressing = (id: number, masterId: number | null) =>
  albumKeyOf({ _tag: "Discogs", releaseId: ReleaseId.make(id), masterId });

describe("contracts", () => {
  it("groups pressings by master, and keeps releases without one apart", () => {
    assert.strictEqual(pressing(1, 9), pressing(2, 9));
    assert.notStrictEqual(pressing(1, null), pressing(2, null));
    // A master and a release can share a number without being the same album.
    assert.notStrictEqual(pressing(9, null), pressing(1, 9));
  });

  it("keeps votes and taste out of the agent's reach", () => {
    const writes = Object.values(Contracts).flatMap((value) =>
      typeof value === "object" && "surfaces" in value && !value.readOnly ? [value] : [],
    );
    const forAgent = writes.filter(({ surfaces }) => surfaces.some((surface) => surface === "agent"));
    assert.deepStrictEqual(
      forAgent.map(({ name }) => name),
      ["suggestRecord"],
    );
  });

  it("bounds what a caller may search for", () => {
    const accepts = Schema.is(searchCatalog.input);
    assert.isTrue(accepts({ query: "dub" }));
    assert.isFalse(accepts({ query: "" }));
    assert.isFalse(accepts({ query: "dub", limit: 21 }));
  });

  it("gives every capability the browser needs an RPC", () => {
    assert.sameMembers(
      [...PickyRpcs.requests.keys()],
      [
        "openCrate",
        "searchCatalog",
        "lookUpRelease",
        "castVote",
        "undoVote",
        "setAside",
        "voteHistory",
        "listLikes",
        "readTaste",
        "setThread",
        "steerDig",
        "digNow",
        "importCollection",
        "forgetCollection",
        "askAgent",
        "serviceStatus",
      ],
    );
  });
});

describe("the fixture catalog", () => {
  it.effect("ranks by matching words and is honest about no match", () =>
    Effect.gen(function* () {
      const catalog = yield* ReleaseCatalog;
      const { releases } = yield* catalog.search("dub ambient France", 3);
      assert.strictEqual(releases[0]?.title, "Night Ferry Dub");
      assert.deepStrictEqual((yield* catalog.search("zzz", 3)).releases, []);
      // A direction whose words are on no record gets no answer, instead of a made-up one.
      const find = (text: string) => catalog.find({ text, depth: "wanted", limit: 9 });
      assert.deepStrictEqual((yield* find("celestial marimbas")).releases, []);
      assert.deepStrictEqual((yield* find("🎷")).releases, []);
      assert.strictEqual((yield* find("by Nadia Kessel")).releases[0]?.title, "Glasshouse");
      assert.strictEqual((yield* find("night ferry")).releases[0]?.title, "Night Ferry Dub");
      assert.strictEqual((yield* Effect.flip(catalog.lookUp(ReleaseId.make(999))))._tag, "ReleaseNotFound");
    }).pipe(Effect.provide(FixtureCatalog)),
  );

  it("never poses as Discogs", () => {
    assert.isTrue(fixtureSleeves.every(({ release }) => release.source._tag === "Fixture"));
  });
});

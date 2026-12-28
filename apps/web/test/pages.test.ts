import { assert, describe, it, layer } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { WatchForFailure } from "../src/ui/player.ts";
import { readingText } from "../src/views/direction.ts";
import { LikesPage } from "../src/views/likes-page.ts";
import { VideoPanel } from "../src/views/listen.ts";
import { TastePage } from "../src/views/taste-page.ts";
import { Api } from "../src/services/api.ts";
import { FakeService, sleeveOf } from "./fixtures.ts";

const button = (name: string) => HtmlLocator.role("button", { name });

describe("VideoPanel", () => {
  it.effect("moves past a video that does not play, and stops when none does", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(VideoPanel, { release: sleeveOf(1, "First").release });
      s.resolve(HtmlCommand.Focus, { found: true });
      const choice = HtmlLocator.role("combobox");
      s.mounted(WatchForFailure, { youtubeId: "aaaaaaaaaaa" }).expect(choice).toHaveValue("1");
      s.mounted(WatchForFailure, { youtubeId: "bbbbbbbbbbb" }).expect(choice).toHaveValue("1");
      s.expect(Locator.text("None of these play here", { exact: false })).toExist();
      s.expect(Locator.text("Search YouTube ↗")).toExist();
    }),
  );
});

describe("readingText", () => {
  it("shows the words themselves when it recognised nothing in them", () => {
    const nothing = { styles: [], countries: [], years: null, avoid: [], deep: false };
    assert.strictEqual(readingText({ ...nothing, search: "moss" }), "Searching the catalog for “moss”");
  });
});

layer(FakeService.pipe(Layer.provideMerge(TestHost.layer())), { buildPerTest: true })("the pages", (it) => {
  it.effect("opens a like to read and hear it again", () =>
    Effect.gen(function* () {
      const api = yield* Api;
      const { sleeve } = yield* api.openCrate({});
      assert(sleeve !== null);
      yield* api.castVote({ albumKey: sleeve.albumKey, verdict: "like" });
      const play = yield* HtmlPlay.make(LikesPage, {});
      yield* play.click(button("First by Null Island"));
      yield* play.expect(Locator.text("A note about First.")).toExist();
      yield* play.click(button("Watch here"));
      yield* play.expect(Locator.text("1 / 2 · 1:01 · Side A")).toExist();
      yield* play.click(button("Close"));
      yield* play.expect(Locator.text("A note about First.")).toBeAbsent();
    }),
  );

  it.effect("steers a thread, and reads a collection export", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TastePage, {});
      yield* play.expect(button("Auto")).toHaveAttribute("aria-pressed", "true");
      yield* play.click(button("Less"));
      yield* play.expect(button("Less")).toHaveAttribute("aria-pressed", "true");
      const file = new File(["release_id,Artist,Title\n1,A,B"], "collection.csv", { type: "text/csv" });
      yield* play.change(HtmlLocator.label("Choose the export (CSV)"), { files: [file] });
      yield* play.expect(HtmlLocator.role("status")).toHaveText("Picky will skip the 1 record you own.");
      yield* play.click(button("Forget it"));
      yield* play.expect(HtmlLocator.role("status")).toHaveText("Your collection is forgotten.");
    }),
  );
});

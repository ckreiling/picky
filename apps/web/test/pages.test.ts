import { assert, describe, it, layer } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { ForgetCollection } from "../src/commands/forget-collection.ts";
import { InView } from "../src/ui/in-view.ts";
import { Overlay } from "../src/ui/overlay.ts";
import { readReport, WatchPlayer } from "../src/ui/player.ts";
import { readingText } from "../src/views/direction.ts";
import { LikesPage } from "../src/views/likes-page.ts";
import { VideoPanel, VideoPanelEvents } from "../src/views/listen.ts";
import { TastePage, TastePageNoDeps } from "../src/views/taste-page.ts";
import { Api } from "../src/services/api.ts";
import { FakeService, sleeveOf, noReading } from "./fixtures.ts";

const button = (name: string) => HtmlLocator.role("button", { name });

const panel = (broken: ReadonlyArray<string>, ids?: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { release } = sleeveOf(1, "First");
    const videos = ids?.map((youtubeId) => ({ youtubeId, title: youtubeId, seconds: null }));
    const s = yield* HtmlScene.make(VideoPanel, {
      release: videos === undefined ? release : { ...release, videos },
      broken,
    });
    s.resolve(HtmlCommand.Focus, { found: true }).mounted(InView, undefined);
    return s;
  });

describe("VideoPanel", () => {
  const choice = HtmlLocator.role("combobox");
  const status = HtmlLocator.role("status");
  const [first, second] = ["aaaaaaaaaaa", "bbbbbbbbbbb"] as const;

  it.effect("moves past a dead video, says so, and stops when none is left", () =>
    Effect.gen(function* () {
      const s = yield* panel([]);
      s.mounted(WatchPlayer, { youtubeId: first, state: "failed" }).expect(choice).toHaveValue("1");
      s.emitted(VideoPanelEvents.Failed({ youtubeId: first }));
      s.expect(status).toHaveText("Skipped a video that does not play here. Starting the player…");
      s.mounted(WatchPlayer, { youtubeId: second, state: "playing" });
      s.expect(status).toHaveText("Skipped a video that does not play here.");
      s.expect(button("Try again")).toBeAbsent();
    }),
  );

  it.effect("starts at a video that is not known to be dead", () =>
    Effect.gen(function* () {
      const s = yield* panel([first]);
      s.expect(choice).toHaveValue("1");
      s.mounted(WatchPlayer, { youtubeId: second, state: "failed" }).expect(choice).toHaveValue("1");
      s.emitted(VideoPanelEvents.Failed({ youtubeId: second }));
      s.expect(Locator.text("None of these play here", { exact: false })).toExist();
      s.click(button("Try again")).expect(status).toHaveText("Starting the player…");
      s.emitted(VideoPanelEvents.Forgot()).expectMount(WatchPlayer({ youtubeId: second }));
    }),
  );

  it.effect("stops at the second video that YouTube holds back, and offers the ways out", () =>
    Effect.gen(function* () {
      const s = yield* panel([]);
      // One of them may only be private, so the next gets a try.
      s.mounted(WatchPlayer, { youtubeId: first, state: "gated" }).expect(choice).toHaveValue("1");
      s.mounted(WatchPlayer, { youtubeId: second, state: "gated" }).expect(choice).toHaveValue("1");
      s.expect(Locator.text("may want a sign-in", { exact: false })).toExist();
      s.expect(Locator.text("Open on YouTube ↗")).toExist().expect(button("Try again")).toExist();
    }),
  );

  it.effect("plays the next one when a video ends", () =>
    Effect.gen(function* () {
      const s = yield* panel([]);
      s.mounted(WatchPlayer, { youtubeId: first, state: "ended" }).expect(choice).toHaveValue("1");
      s.mounted(WatchPlayer, { youtubeId: second, state: "ended" }).expect(choice).toHaveValue("1");
      s.expect(status).toHaveText("That was the last one.");
    }),
  );
});

const read = (message: object) => readReport(JSON.stringify(message));

describe("VideoPanel, after a video was heard", () => {
  it.effect("does not go back to it when the next one is held back", () =>
    Effect.gen(function* () {
      const s = yield* panel([]);
      s.mounted(WatchPlayer, { youtubeId: "aaaaaaaaaaa", state: "ended" });
      s.mounted(WatchPlayer, { youtubeId: "bbbbbbbbbbb", state: "gated" });
      s.expect(HtmlLocator.role("combobox")).toHaveValue("1").expect(button("Try again")).toExist();
    }),
  );

  it.effect("nor when the next one is dead, and does not say that none plays", () =>
    Effect.gen(function* () {
      const s = yield* panel([]);
      s.mounted(WatchPlayer, { youtubeId: "aaaaaaaaaaa", state: "ended" });
      s.mounted(WatchPlayer, { youtubeId: "bbbbbbbbbbb", state: "failed" });
      s.emitted(VideoPanelEvents.Failed({ youtubeId: "bbbbbbbbbbb" }));
      s.expect(HtmlLocator.role("status")).toHaveText(
        "This video does not play here. YouTube itself may still have it.",
      );
    }),
  );

  it.effect("nor to one that was held back, however it came around", () =>
    Effect.gen(function* () {
      const s = yield* panel([], ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"]);
      const picker = HtmlLocator.role("combobox");
      s.expectMount(WatchPlayer({ youtubeId: "aaaaaaaaaaa" })).change(picker, "1");
      s.mounted(WatchPlayer, { youtubeId: "bbbbbbbbbbb", state: "ended" }).expect(picker).toHaveValue("2");
      s.mounted(WatchPlayer, { youtubeId: "ccccccccccc", state: "gated" }).expect(picker).toHaveValue("0");
      s.mounted(WatchPlayer, { youtubeId: "aaaaaaaaaaa", state: "ended" }).expect(picker).toHaveValue("0");
      s.expect(HtmlLocator.role("status")).toHaveText("That was the last one.");
    }),
  );

  it.effect("remembers both when the listener picks one by hand", () =>
    Effect.gen(function* () {
      const s = yield* panel([], ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc", "ddddddddddd"]);
      const picker = HtmlLocator.role("combobox");
      s.mounted(WatchPlayer, { youtubeId: "aaaaaaaaaaa", state: "ended" });
      s.mounted(WatchPlayer, { youtubeId: "bbbbbbbbbbb", state: "gated" }).expect(picker).toHaveValue("2");
      s.mounted(WatchPlayer, { youtubeId: "ccccccccccc", state: "playing" });
      s.click(button("Try the next video")).expect(picker).toHaveValue("3");
      s.mounted(WatchPlayer, { youtubeId: "ddddddddddd", state: "gated" }).expect(picker).toHaveValue("3");
      s.expect(button("Try again")).toExist();
      // Trying again forgets what was held back, and still not what was heard.
      s.click(button("Try again")).emitted(VideoPanelEvents.Forgot());
      s.mounted(WatchPlayer, { youtubeId: "ddddddddddd", state: "gated" }).expect(picker).toHaveValue("1");
      s.expectMount(WatchPlayer({ youtubeId: "bbbbbbbbbbb" }));
    }),
  );

  it.effect("nor to one that played, whatever it did after that", () =>
    Effect.gen(function* () {
      const picker = HtmlLocator.role("combobox");
      const buffered = yield* panel([]);
      buffered.mounted(WatchPlayer, { youtubeId: "aaaaaaaaaaa", state: "playing" });
      buffered.mounted(WatchPlayer, { youtubeId: "aaaaaaaaaaa", state: "starting" });
      buffered.click(button("Try the next video")).expect(picker).toHaveValue("1");
      buffered.mounted(WatchPlayer, { youtubeId: "bbbbbbbbbbb", state: "failed" });
      buffered.emitted(VideoPanelEvents.Failed({ youtubeId: "bbbbbbbbbbb" }));
      buffered.expect(picker).toHaveValue("1").expect(button("Try again")).toExist();
    }),
  );

  it.effect("tries the rest when a dead one came between two that were held back", () =>
    Effect.gen(function* () {
      const s = yield* panel([], ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc", "ddddddddddd"]);
      s.mounted(WatchPlayer, { youtubeId: "aaaaaaaaaaa", state: "gated" });
      s.mounted(WatchPlayer, { youtubeId: "bbbbbbbbbbb", state: "failed" });
      s.emitted(VideoPanelEvents.Failed({ youtubeId: "bbbbbbbbbbb" }));
      s.mounted(WatchPlayer, { youtubeId: "ccccccccccc", state: "gated" });
      s.expect(HtmlLocator.role("combobox")).toHaveValue("3");
      s.expectMount(WatchPlayer({ youtubeId: "ddddddddddd" }));
    }),
  );
});

describe("TastePage, without a service", () => {
  it.effect("does one thing with the collection at a time", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TastePageNoDeps, {});
      const taste = {
        mode: "fixture",
        threads: [],
        direction: null,
        earlier: [],
        liked: 0,
        passed: 0,
      } as const;
      s.loaded("taste", { ...taste, owned: 3 }).expectMount(Overlay({}));
      const file = new File(["release_id,Artist,Title\n1,A,B"], "collection.csv", { type: "text/csv" });
      s.click(button("Forget it")).keepPending(ForgetCollection);
      s.expect(button("Forget it")).toBeDisabled();
      s.change(HtmlLocator.label("One moment…"), { files: [file] });
      assert.strictEqual(s.pending.length, 1);
      s.resolve(ForgetCollection, { forgotten: 3 }).loaded("taste", { ...taste, owned: 0 });
      s.expectMount(InView({})).expect(HtmlLocator.label("Choose the export (CSV)")).toExist();
    }),
  );
});

describe("readReport", () => {
  it("understands what YouTube's player says, and nothing else", () => {
    assert.deepStrictEqual(read({ event: "onError", info: 150 }), { state: undefined, refusal: "failed" });
    assert.deepStrictEqual(read({ event: "infoDelivery", info: { playerState: 1 } }), {
      state: "playing",
      refusal: undefined,
    });
    assert.deepStrictEqual(
      read({ event: "infoDelivery", info: { playerState: -1, videoData: { errorCode: "auth" } } }),
      { state: "waiting", refusal: "gated" },
    );
    assert.deepStrictEqual(read({ event: "onStateChange", info: 0 }), { state: "ended", refusal: undefined });
    assert.isUndefined(readReport("hello"));
    assert.isUndefined(readReport({ event: "onError" }));
  });
});

describe("readingText", () => {
  it("shows the words themselves when it recognised nothing in them", () => {
    assert.strictEqual(readingText(noReading), "Nothing to look for in these words");
    assert.strictEqual(readingText({ ...noReading, search: "moss" }), "Searching the catalog for “moss”");
  });

  it("says which part is a guess", () => {
    const reading = { ...noReading, search: "warm dub", styles: ["Dub"], moods: ["warm"] };
    assert.strictEqual(readingText(reading), "Looking for Dub. Guessing at the mood: warm");
    assert.strictEqual(readingText({ ...reading, search: "warm", styles: [] }), "Guessing at the mood: warm");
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
      yield* play.click(button("Listen 2 videos"));
      yield* play.expect(Locator.text("1 / 2 · 1:01 · Side A")).toExist();
      yield* play.click(button("Close"));
      yield* play.expect(Locator.text("A note about First.")).toBeAbsent();
    }),
  );

  it.effect("lists what was asked for apart from the votes, and goes back to an earlier direction", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TastePage, {});
      yield* play.expect(Locator.text("Nothing in particular yet.", { exact: false })).toExist();
      yield* play.click(button("More"));
      yield* play.expect(Locator.text("Nothing in particular yet.", { exact: false })).toBeAbsent();
      yield* play.expect(Locator.text("Following. Digs look for more, until you stop.")).toExist();

      yield* play.click(button("Tune the dig"));
      yield* play.click(button("Brazilian records"));
      const now = HtmlLocator.role("heading", { name: "“Brazilian samba, bossa nova and MPB”" });
      yield* play.expect(now).toExist();
      yield* play.click(button("Clear it"));
      yield* play.expect(now).toBeAbsent();
      yield* play.click(button("Brazilian samba, bossa nova and MPB"));
      yield* play.expect(now).toExist();
      yield* play.click(button("Undo that change"));
      yield* play.expect(now).toBeAbsent();
    }),
  );

  it.effect("steers a thread, and reads a collection export", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TastePage, {});
      yield* play.expect(button("Auto")).toHaveAttribute("aria-pressed", "true");
      yield* play.click(button("Less"));
      yield* play.expect(button("Less")).toHaveAttribute("aria-pressed", "true");
      yield* play.click(button("Undo that change"));
      yield* play.expect(button("Auto")).toHaveAttribute("aria-pressed", "true");
      // Choosing what already is chosen says nothing new, and keeps the undo of the last change.
      yield* play.click(button("Less"));
      yield* play.click(button("Less"));
      yield* play.click(button("Undo that change"));
      yield* play.expect(button("Auto")).toHaveAttribute("aria-pressed", "true");
      yield* play.click(button("Less"));
      const file = new File(["release_id,Artist,Title\n1,A,B"], "collection.csv", { type: "text/csv" });
      yield* play.change(HtmlLocator.label("Choose the export (CSV)"), { files: [file] });
      yield* play.expect(Locator.text("Picky will skip the 1 record you own.")).toExist();
      yield* play.click(button("Forget it"));
      yield* play.expect(Locator.text("Your collection is forgotten.")).toExist();
      // That leaves the last change and its undo alone.
      yield* play.click(button("Undo that change"));
      yield* play.expect(button("Auto")).toHaveAttribute("aria-pressed", "true");
    }),
  );
});

import { assert, describe, it, layer } from "@effect/vitest";
import {
  AlbumKey,
  type Answer,
  DirectionReplaced,
  type MoodHint,
  SleeveNotCurrent,
  StorageFailed,
  type Vote,
  VoteId,
} from "@picky/contracts";
import { Effect, Layer } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { CastVote } from "../src/commands/cast-vote.ts";
import { DigNow } from "../src/commands/dig-now.ts";
import { Refresh } from "../src/commands/refresh.ts";
import { SteerDig } from "../src/commands/steer-dig.ts";
import { SetAside } from "../src/commands/set-aside.ts";
import { SetThread } from "../src/commands/set-thread.ts";
import { FromTop } from "../src/ui/from-top.ts";
import { Overlay } from "../src/ui/overlay.ts";
import { RecordShown } from "../src/ui/record-shown.ts";
import { SwipeSleeve } from "../src/ui/swipe.ts";
import { CratePage, CratePageNoDeps } from "../src/views/crate-page.ts";
import { at, crateAt, FakeService, noReading } from "./fixtures.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const heading = (name: string) => HtmlLocator.role("heading", { name });
const like = button("Like");
const undo = button("Undo the last vote");

const earlierVote: Vote = {
  voteId: VoteId.make(1),
  albumKey: AlbumKey.make("discogs/release/1"),
  artist: "Null Island",
  title: "First",
  verdict: "like",
  castAt: at,
};
const swipe = SwipeSleeve({ directions: ["left", "right"], distance: 70, velocity: 0.5 });
const heldSwipe = SwipeSleeve({ directions: [], distance: 70, velocity: 0.5 });
const keyAt = (position: number) => ({
  albumKey: crateAt(position).sleeve?.albumKey ?? AlbumKey.make("none"),
});
const noVotes = { liked: 0, passed: 0, recent: [] };

/** The page has the crate as it is after everything that was changed. */
const caughtUp = { _tag: "CaughtUp" } as const;

/** A record that waits and has the tag, with what there is to go by for a late night mood. */
const dubAnswer = (id: number, title: string, hints: ReadonlyArray<MoodHint>): Answer => ({
  albumKey: AlbumKey.make(`discogs/release/${id}`),
  artist: "Null Island",
  title,
  year: 1979,
  country: null,
  coverUrl: null,
  match: {
    facts: ["Dub"],
    found: null,
    mood: { hints, unknown: hints.some(({ _tag }) => _tag !== "Title") ? [] : ["late night"] },
    byMeaning: hints.some(({ _tag }) => _tag === "Meaning"),
  },
});

/** One that no fact speaks for. */
const without = (answer: Answer): Answer => ({ ...answer, match: { ...answer.match, facts: [] } });

const lateNight = {
  text: "late night dub",
  scope: "lasting",
  votesLeft: null,
  reading: { ...noReading, search: "late night dub", styles: ["Dub"], moods: ["late night"] },
} as const;

/** The page with this crate, up and at rest. */
const openedWith = (changes: Parameters<typeof crateAt>[1]) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(CratePageNoDeps, {});
    return s
      .loaded("crate", crateAt(0, changes))
      .loaded("history", noVotes)
      .expectMount(heldSwipe)
      .expectMount(Overlay({}))
      .mounted(RecordShown, keyAt(0))
      .subscription("CaughtUp", caughtUp);
  });

const opened = Effect.gen(function* () {
  const s = yield* HtmlScene.make(CratePageNoDeps, {});
  return s
    .loaded("crate", crateAt(0))
    .loaded("history", noVotes)
    .expectMount(heldSwipe)
    .expectMount(Overlay({}))
    .mounted(RecordShown, keyAt(0))
    .subscription("CaughtUp", caughtUp);
});

describe("CratePage, without a service", () => {
  it.effect("shows every spelling of a name, and no placeholder of the catalog", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CratePageNoDeps, {});
      const { sleeve } = crateAt(0);
      assert(sleeve !== null);
      const release = {
        ...sleeve.release,
        title: "Brasilian Skies = ブラジリアン・スカイズ",
        label: "Not On Label",
        catalogNumber: "none",
      };
      s.loaded("crate", crateAt(0, { sleeve: { ...sleeve, release } }))
        .loaded("history", noVotes)
        .expectMount(heldSwipe)
        .expectMount(Overlay({}))
        .mounted(RecordShown, keyAt(0))
        .subscription("CaughtUp", caughtUp);
      s.expect(Locator.text("Brasilian Skies")).toExist();
      s.expect(Locator.text("ブラジリアン・スカイズ")).toExist();
      s.expect(Locator.text("France  ·  1979")).toExist();
    }),
  );

  it.effect("takes no vote until it knows the record", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CratePageNoDeps, {});
      s.keepPending("crate").keepPending("history");
      s.fireDocument("keydown", { key: "ArrowRight" });
      assert.deepStrictEqual(s.pending, []);
      s.loaded("crate", crateAt(0))
        .loaded("history", noVotes)
        .expectMount(heldSwipe)
        .expectMount(Overlay({}))
        .mounted(RecordShown, keyAt(0))
        .subscription("CaughtUp", caughtUp);
      s.expect(heading("First")).toExist().expect(undo).toBeDisabled();
    }),
  );

  it.effect("keeps the judged record up until it is saved and gone, and takes one vote for it", () =>
    Effect.gen(function* () {
      const s = yield* opened;
      s.click(like);
      const count = s.pending.length;
      for (const key of ["ArrowLeft", "ArrowRight", "u"]) {
        s.keepPending(CastVote).keepPending(HtmlCommand.WaitForAnimations).fireDocument("keydown", { key });
      }
      assert.strictEqual(s.pending.length, count);

      // The crate has moved on, but the sleeve is still flying out.
      s.keepPending(CastVote).keepPending(HtmlCommand.WaitForAnimations).click(button("Listen 2 videos"));
      s.resolve(CastVote, earlierVote).loaded("crate", crateAt(1)).loaded("history", noVotes);
      s.expect(heading("First")).toExist();
      s.resolve(HtmlCommand.WaitForAnimations, { found: true });
      s.expect(heading("Second")).toExist().expectMount(swipe).mounted(RecordShown, keyAt(1));
      s.expect(HtmlLocator.role("status")).toHaveText("Liked First.");
      s.expect(button("Listen 2 videos")).toExist();
    }),
  );

  it.effect("votes with a swipe to the side it went", () =>
    Effect.gen(function* () {
      const s = yield* opened;
      s.mounted(SwipeSleeve, { _tag: "Started" }).mounted(SwipeSleeve, { _tag: "Cancelled" });
      assert.deepStrictEqual(s.pending, []);
      s.mounted(SwipeSleeve, { _tag: "Dismissed", direction: "left" });
      s.resolve(CastVote, { ...earlierVote, verdict: "pass" })
        .loaded("crate", crateAt(1))
        .loaded("history", noVotes);
      s.resolve(HtmlCommand.WaitForAnimations, { found: true });
      s.expect(HtmlLocator.role("status"))
        .toHaveText("Passed on First.")
        .expectMount(swipe)
        .mounted(RecordShown, keyAt(1));
    }),
  );

  it.effect("brings the record back when a vote is refused, and looks again", () =>
    Effect.gen(function* () {
      const s = yield* opened;
      const refusal = new SleeveNotCurrent({ albumKey: AlbumKey.make("discogs/release/1") });
      s.click(like).resolve(HtmlCommand.WaitForAnimations, { found: true }).fail(CastVote, refusal);
      s.expect(HtmlLocator.role("alert")).toHaveText(refusal.message);
      s.expect(heading("First")).toExist().resolve(Refresh, undefined);
      // Until it has looked again, the record on screen may be the wrong one.
      s.click(like);
      assert.deepStrictEqual(s.pending, []);
      s.loaded("crate", crateAt(0)).loaded("history", noVotes).subscription("CaughtUp", caughtUp);
      // The next try goes through.
      s.click(like).resolve(CastVote, earlierVote).loaded("crate", crateAt(1)).loaded("history", noVotes);
      s.resolve(HtmlCommand.WaitForAnimations, { found: true });
      s.expect(heading("Second")).toExist().expectMount(swipe).mounted(RecordShown, keyAt(1));
    }),
  );

  it.effect("keeps the record on screen when the service stops answering", () =>
    Effect.gen(function* () {
      const s = yield* opened;
      s.loadFailed("crate", new StorageFailed({ operation: "read the crate" }));
      s.expect(heading("First")).toExist().expect(HtmlLocator.role("alert")).toExist();
    }),
  );

  it.effect("does not play the next record because the last one was playing", () =>
    Effect.gen(function* () {
      const s = yield* opened;
      const watch = button("Listen 2 videos");
      s.click(watch);
      // Another tab voted, so a refresh brings another record.
      s.loaded("crate", crateAt(1)).expectMount(swipe).mounted(RecordShown, keyAt(1));
      s.expect(heading("Second")).toExist().expect(watch).toExist();
      // Coming back to the first one must not start it again either.
      s.loaded("crate", crateAt(0)).expectMount(swipe).mounted(RecordShown, keyAt(0));
      s.expect(watch).toExist();
      // Nor must an empty crate in between.
      s.click(watch).expect(watch).toBeAbsent();
      s.loaded("crate", crateAt(2)).mounted(RecordShown, { albumKey: null });
      s.loaded("crate", crateAt(0))
        .expectMount(swipe)
        .expectMount(Overlay({}))
        .mounted(RecordShown, keyAt(0));
      s.expect(watch).toExist();
    }),
  );

  it.effect("counts what waits and what was asked for, and says how to hear a record without a video", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CratePageNoDeps, {});
      const { sleeve } = crateAt(0);
      assert(sleeve !== null);
      const silent = { ...sleeve, release: { ...sleeve.release, videos: [] } };
      s.loaded(
        "crate",
        crateAt(0, {
          sleeve: silent,
          ahead: ["asked", "guess", "followed", ...Array.from({ length: 29 }, () => "open" as const)],
          remaining: 33,
          steering: {
            ...crateAt(0).steering,
            answers: [dubAnswer(8, "Plain", []), dubAnswer(9, "Other", [])],
          },
        }),
      )
        .loaded("history", noVotes)
        .expectMount(heldSwipe)
        .expectMount(Overlay({}))
        .mounted(RecordShown, keyAt(0))
        .subscription("CaughtUp", caughtUp);
      s.expect(Locator.text("33 to go · 2 fit · 1 followed")).toExist();
      s.expect(Locator.text("+2")).toExist();
      s.expect(HtmlLocator.role("link", { name: "Search YouTube ↗" })).toExist();
    }),
  );

  it.effect("says what a thread is when it is turned down, and takes back only the last change", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CratePageNoDeps, {});
      const [style, player] = crateAt(0).trails;
      assert(style !== undefined && player !== undefined);
      s.loaded("crate", crateAt(0, { trails: [style, { ...player, stance: "pause" }] }))
        .loaded("history", noVotes)
        .expectMount(heldSwipe)
        .expectMount(Overlay({}))
        .mounted(RecordShown, keyAt(0))
        .subscription("CaughtUp", caughtUp);
      const paused = button("Ada Null: Pause. Leave it to your votes again");
      s.expect(paused).toExist().expect(button("Follow Ada Null")).toBeAbsent();
      // Two quick changes: the page still shows the first state, and Undo goes back to the one between.
      s.click(button("More Dub")).keepPending(SetThread).click(paused);
      s.resolve(SetThread, { thread: style.thread, stance: "more", before: "auto" });
      s.resolve(SetThread, { thread: player.thread, stance: "auto", before: "less" });
      s.loaded("crate", crateAt(0)).loaded("history", noVotes);
      s.click(button("Undo that change"));
      assert.deepStrictEqual(s.pending.at(-1)?.command.args, { thread: player.thread, stance: "less" });
      s.resolve(SetThread, { thread: player.thread, stance: "less", before: "auto" });
      s.loaded("crate", crateAt(0)).loaded("history", noVotes);
      s.expect(button("Undo that change")).toBeAbsent();
    }),
  );

  it.effect("keeps the newest change next to Undo when an older one is answered late", () =>
    Effect.gen(function* () {
      const s = yield* opened;
      const [style] = crateAt(0).trails;
      assert(style !== undefined);
      const reading = { ...noReading, avoid: ["Disco"] };
      const direction = { text: "no disco", scope: "lasting", votesLeft: null, reading } as const;
      s.loaded("crate", crateAt(0, { direction }));
      s.click(button("More Dub")).keepPending(SetThread).click(button("Clear"));
      s.keepPending(SetThread).resolve(SteerDig, { direction: null, before: direction });
      s.loaded("crate", crateAt(0)).loaded("history", noVotes);
      s.resolve(SetThread, { thread: style.thread, stance: "more", before: "auto" });
      s.loaded("crate", crateAt(0)).loaded("history", noVotes);
      s.expect(HtmlLocator.role("status")).toHaveText("Back to a little of everything.");
      s.click(button("Undo that change"));
      assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
        text: "no disco",
        scope: "lasting",
        // Only when nothing else was asked for since.
        replaces: null,
      });
      s.resolve(SteerDig, { direction, before: null });
      s.loaded("crate", crateAt(0, { direction })).loaded("history", noVotes);
    }),
  );

  it.effect("keeps a change made after a vote next to Undo when the vote is answered late", () =>
    Effect.gen(function* () {
      const s = yield* opened;
      const [style] = crateAt(0).trails;
      assert(style !== undefined);
      s.click(like)
        .keepPending(CastVote)
        .keepPending(HtmlCommand.WaitForAnimations)
        .click(button("More Dub"));
      s.keepPending(CastVote).keepPending(HtmlCommand.WaitForAnimations);
      s.resolve(SetThread, { thread: style.thread, stance: "more", before: "auto" });
      s.resolve(HtmlCommand.WaitForAnimations, { found: true });
      s.resolve(CastVote, earlierVote);
      s.loaded("crate", crateAt(1)).loaded("history", noVotes);
      s.expectMount(swipe).mounted(RecordShown, keyAt(1));
      s.expect(button("Undo that change")).toExist();
    }),
  );

  it.effect("keeps what the catalog says apart from a guess at the mood, and goes to any answer", () =>
    Effect.gen(function* () {
      const plain = dubAnswer(8, "Plain", [{ _tag: "Title", word: "Night" }]);
      const near = dubAnswer(9, "Afterglow", [{ _tag: "Meaning" }]);
      const answers = [plain, near];
      const { steering } = crateAt(0);
      const digging = { digging: true, last: null, nextTryAt: null };
      const busy = { ...digging, progress: { looked: 40, checked: 2, added: 0, isAnswering: true } };
      const s = yield* openedWith({ direction: lateNight, dig: busy });
      s.expect(Locator.text("This record is not a match · Digging for some… 40 looked at")).toExist();
      s.expect(Locator.text("Digging for more")).toBeAbsent();
      s.expect(Locator.text("See 0 matches")).toBeAbsent();

      // The first one that fits is the next stop, wherever it is in the crate.
      s.loaded("crate", crateAt(0, { direction: lateNight, steering: { ...steering, answers } }));
      s.expect(Locator.text("See 2 matches")).toExist();
      s.expect(Locator.text("1 with a guess at the mood")).toExist();
      s.expect(button("Skip to it: Plain")).toExist();

      // From a record that only fits by its tags, the next stop is one with a guess. A word in a title is none.
      const { match } = plain;
      s.loaded("crate", crateAt(0, { direction: lateNight, steering: { ...steering, answers, match } }));
      s.expect(Locator.text("This record fits: Dub")).toExist();
      s.expect(Locator.text("Mood: unknown")).toExist();
      s.click(button("Try it: Afterglow"))
        .resolve(SetAside.make({ ...keyAt(0), next: near.albumKey }), keyAt(0))
        .loaded("crate", crateAt(1, { direction: lateNight, remaining: 2 }))
        .loaded("history", noVotes)
        .resolve(HtmlCommand.WaitForAnimations, { found: true })
        .expectMount(swipe)
        .mounted(RecordShown, keyAt(1));
      s.expect(heading("Second")).toExist();

      // The one that made way is one press away, and comes back without a vote.
      s.click(button("Go back to it"))
        .resolve(SetAside.make({ ...keyAt(1), next: keyAt(0).albumKey }), keyAt(1))
        .loaded("crate", crateAt(0, { direction: lateNight }))
        .loaded("history", noVotes)
        .resolve(HtmlCommand.WaitForAnimations, { found: true })
        .expectMount(swipe)
        .mounted(RecordShown, keyAt(0));
      s.expect(heading("First")).toExist();
    }),
  );

  describe("while the page still shows what was there before a change", () => {
    const following = Effect.gen(function* () {
      const [style] = crateAt(0).trails;
      assert(style !== undefined);
      const steering = {
        ...crateAt(0).steering,
        following: [{ thread: style.thread, here: false, waiting: 1 }],
        nextFits: true,
        waiting: 1,
      };
      const next = { albumKey: keyAt(1).albumKey, artist: "Null Island", title: "Second", coverUrl: null };
      const s = yield* openedWith({ steering, next });
      const before = crateAt(0, { steering, next });
      s.expect(stale).toBeEnabled();
      s.click(button("Stop following Dub")).expect(stale).toBeDisabled();
      return { s, before, stopped: { thread: style.thread, stance: "auto", before: "more" } as const };
    });
    const stale = button("Skip to it: Second");
    const said = HtmlLocator.role("status");

    it.effect("leads nowhere, and says so only with the new crate", () =>
      Effect.gen(function* () {
        const { s, stopped } = yield* following;
        s.resolve(SetThread, stopped);
        s.expect(stale).toBeDisabled().expect(said).toHaveText("");
        s.loaded("crate", crateAt(0)).loaded("history", noVotes);
        s.expect(stale).toBeAbsent().expect(button("Undo that change")).toBeEnabled();
      }),
    );

    it.effect("nor when the new crate takes too long", () =>
      Effect.gen(function* () {
        const { s, before, stopped } = yield* following;
        s.resolve(SetThread, stopped).loaded("crate", before, { waiting: true }).waitExpired(SetThread);
        s.expect(stale).toBeDisabled().expect(said).toHaveText("");
        s.fireDocument("keydown", { key: "ArrowRight" });
        assert.deepStrictEqual(s.pending, []);
        s.loaded("crate", crateAt(0)).loaded("history", noVotes).subscription("CaughtUp", caughtUp);
        s.expect(stale).toBeAbsent().expect(said).toHaveText("Dub is back to following your votes.");
      }),
    );

    it.effect("nor when it cannot be read", () =>
      Effect.gen(function* () {
        const { s, stopped } = yield* following;
        const direction = { ...lateNight, text: "dub" };
        s.loaded("crate", crateAt(0, { direction })).expect(button("Clear")).toBeEnabled();
        const failure = new StorageFailed({ operation: "read the crate" });
        s.resolve(SetThread, stopped).loadFailed("crate", failure).loaded("history", noVotes);
        s.expect(said).toHaveText("");
        // What is asked for by now may not be what the page shows, so Clear says which one it means.
        s.click(button("Clear"));
        assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
          text: null,
          scope: "crate",
          replaces: "dub",
        });
        const refusal = new DirectionReplaced({ text: "Japanese fusion" });
        s.fail(SteerDig, refusal).loaded("history", noVotes);
        s.loaded("crate", crateAt(0, { direction }))
          .expect(HtmlLocator.role("alert"))
          .toHaveText(refusal.message);
        s.loaded("crate", crateAt(0)).subscription("CaughtUp", caughtUp);
        s.expect(stale).toBeAbsent();
      }),
    );

    it.effect("nor when the change failed, which may have been made all the same", () =>
      Effect.gen(function* () {
        const { s } = yield* following;
        s.fail(SetThread, new StorageFailed({ operation: "save that" }));
        s.expect(stale).toBeDisabled().expect(HtmlLocator.role("alert")).toHaveCount(1);
        s.loaded("crate", crateAt(0)).loaded("history", noVotes).subscription("CaughtUp", caughtUp);
        s.expect(stale).toBeAbsent();
      }),
    );
  });

  it.effect("is behind when it opens while another page's change is still on its way", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CratePageNoDeps, {});
      const { steering } = crateAt(0);
      const old = crateAt(0, {
        direction: lateNight,
        steering: { ...steering, answers: [dubAnswer(8, "Plain", [])] },
      });
      s.loaded("crate", old, { waiting: true })
        .loaded("history", noVotes)
        .expectMount(Overlay({}))
        .expectMount(heldSwipe)
        .mounted(RecordShown, keyAt(0));
      assert.notInclude(s.subscriptions, "CaughtUp");
      s.expect(button("Skip to it: Plain")).toBeDisabled();
    }),
  );

  it.effect("takes no verdict from a press that began on another record", () =>
    Effect.gen(function* () {
      const s = yield* opened;
      const buttons = HtmlLocator.role("group", { name: /^Your verdict on/ });
      for (const press of ["pointerdown", "keydown"] as const) {
        if (press === "pointerdown") s.fire(buttons, "pointerdown");
        else s.fire(buttons, "keydown", { key: " " });
        // Another tab votes before it comes up again.
        s.loaded("crate", crateAt(1, { remaining: 2 }))
          .expectMount(swipe)
          .mounted(RecordShown, keyAt(1));
        s.fire(like, "click");
        assert.deepStrictEqual(s.pending, []);
        s.loaded("crate", crateAt(0)).expectMount(swipe).mounted(RecordShown, keyAt(0));
      }
      // Nor from Enter that is still down, which a browser takes for one press after the other.
      s.fireDocument("keydown", { key: "Enter", repeat: true });
      assert.isTrue(s.defaultPrevented);
      s.fireDocument("keydown", { key: "Enter", repeat: false }).expectIgnored();
      assert.isFalse(s.defaultPrevented);
      // A shortcut is no press of a button.
      s.fire(buttons, "keydown", { key: "ArrowDown" }).expectIgnored();
      // One that began here counts.
      s.fire(buttons, "pointerdown").click(like);
      s.resolve(CastVote, earlierVote).loaded("crate", crateAt(1)).loaded("history", noVotes);
      s.resolve(HtmlCommand.WaitForAnimations, { found: true });
      s.expect(heading("Second")).toExist().expectMount(swipe).mounted(RecordShown, keyAt(1));
    }),
  );

  it.effect("keeps the Undo of a newer change when an older one is refused late", () =>
    Effect.gen(function* () {
      const s = yield* openedWith({ direction: lateNight });
      s.click(button("More Dub")).keepPending(SetThread).click(button("Clear"));
      s.keepPending(SetThread).resolve(SteerDig, { direction: null, before: lateNight });
      s.loaded("crate", crateAt(0)).loaded("history", noVotes);
      s.fail(SetThread, new StorageFailed({ operation: "save that" }));
      s.loaded("crate", crateAt(0)).subscription("CaughtUp", caughtUp);
      s.expect(HtmlLocator.role("status")).toHaveText("Back to a little of everything.");
      s.expect(button("Undo that change")).toBeEnabled();
    }),
  );

  it.effect("does not show the matches of an earlier request as those of a new one", () =>
    Effect.gen(function* () {
      const { steering } = crateAt(0);
      const answers = [dubAnswer(8, "Plain", [])];
      const s = yield* openedWith({ direction: lateNight, steering: { ...steering, answers } });
      s.click(Locator.text("See 1 match")).mounted(FromTop({ text: lateNight.text }), undefined);
      const tile = button("Bring up Plain by Null Island");
      s.expect(tile).toBeEnabled();
      // Another tab turns the dig, and the same record fits that too.
      const direction = { ...lateNight, text: "deep dub" };
      s.loaded("crate", crateAt(0, { direction, steering: { ...steering, answers } }));
      s.expect(tile).toBeDisabled();
      s.click(button("Show what fits now"));
      s.expect(tile).toBeEnabled();
      s.expect(Locator.text("“deep dub”", { exact: false })).toExist();
      s.loaded("crate", crateAt(0)).expect(tile).toBeDisabled();
      s.expect(Locator.text("You no longer ask for this.")).toExist();
    }),
  );

  it.effect("does not send a record away that another tab brought back already", () =>
    Effect.gen(function* () {
      const s = yield* openedWith({});
      s.click(button("Not now"))
        .resolve(SetAside, keyAt(0))
        .loaded("crate", crateAt(1, { remaining: 2 }))
        .loaded("history", noVotes)
        .resolve(HtmlCommand.WaitForAnimations, { found: true })
        .expectMount(swipe)
        .mounted(RecordShown, keyAt(1));
      s.expect(button("Go back to it")).toBeEnabled();
      s.loaded("crate", crateAt(0)).expectMount(swipe).mounted(RecordShown, keyAt(0));
      s.expect(button("Go back to it")).toBeAbsent();
    }),
  );

  it.effect("keeps waiting for a move when a dig is refused meanwhile", () =>
    Effect.gen(function* () {
      const { steering } = crateAt(0);
      const answers = [dubAnswer(8, "Plain", [])];
      const s = yield* openedWith({ direction: lateNight, steering: { ...steering, answers } });
      s.click(button("Skip to it: Plain"))
        .keepPending(SetAside)
        .keepPending(HtmlCommand.WaitForAnimations)
        .click(button("Dig now"));
      s.keepPending(SetAside)
        .keepPending(HtmlCommand.WaitForAnimations)
        .fail(DigNow, new StorageFailed({ operation: "dig" }));
      s.expect(button("Skip to it: Plain")).toBeDisabled();
      s.keepPending(SetAside)
        .keepPending(HtmlCommand.WaitForAnimations)
        .fireDocument("keydown", { key: "ArrowRight" });
      assert.strictEqual(s.pending.length, 2);
      s.resolve(SetAside, keyAt(0))
        .loaded("crate", crateAt(1))
        .loaded("history", noVotes)
        .resolve(HtmlCommand.WaitForAnimations, { found: true })
        .expectMount(swipe)
        .mounted(RecordShown, keyAt(1));
    }),
  );

  it.effect("shows the matches as covers, by how much is known, and moves none until asked", () =>
    Effect.gen(function* () {
      const { steering } = crateAt(0);
      const tags: MoodHint = { _tag: "Tags", moods: ["late night"], tags: ["Ambient", "Ballad"] };
      const near = dubAnswer(30, "Afterglow", [{ _tag: "Meaning" }]);
      const tagged = dubAnswer(31, "Lean", [tags]);
      const plain = dubAnswer(32, "Plain", []);
      const loose = [
        without(dubAnswer(36, "Drift", [tags])),
        without(dubAnswer(33, "Night Ferry", [{ _tag: "Title", word: "Night" }])),
      ];
      const kept = [dubAnswer(34, "Later", [{ _tag: "Meaning" }])];
      const withAnswers = (answers: ReadonlyArray<Answer>) =>
        crateAt(0, { direction: lateNight, steering: { ...steering, answers, kept } });
      const s = yield* openedWith({
        direction: lateNight,
        steering: { ...steering, answers: [plain, near, tagged, ...loose], kept },
      });
      s.expect(Locator.text("2 to go · 3 fit, 2 may fit")).toExist();
      // It counts the same records that it opens.
      s.expect(Locator.text("4 with a guess at the mood")).toExist();
      s.click(Locator.text("See 6 matches")).mounted(FromTop({ text: lateNight.text }), undefined);
      const names = Locator.inside(HtmlLocator.role("listitem"), Locator.tag("strong"));
      const expectOrder = (titles: ReadonlyArray<string>) =>
        assert.deepStrictEqual(
          s.all(Locator.inside(HtmlLocator.role("dialog", { name: "Matches" }), names)).map(Locator.textOf),
          titles,
        );
      const before = ["Afterglow", "Lean", "Plain", "Drift", "Night Ferry", "Later"];
      expectOrder(before);
      for (const name of [
        "Fit, and close in meaning",
        "Fit, with tags that lean your way",
        "Fit, mood unknown",
        "May fit, by their tags",
        "May fit, mood unknown",
        "At the back",
      ]) {
        s.expect(HtmlLocator.role("region", { name })).toExist();
      }

      // The slower search finds one that is here already, and one more. Nothing moves yet.
      const promoted = dubAnswer(32, "Plain", [{ _tag: "Meaning" }]);
      s.loaded("crate", withAnswers([promoted, near, tagged, ...loose]));
      expectOrder(before);
      s.expect(button("Sort again, more is known now")).toExist();
      const late = dubAnswer(35, "Newcomer", [{ _tag: "Meaning" }]);
      s.loaded("crate", withAnswers([late, promoted, near, tagged]));
      expectOrder(before);
      // One that is gone keeps its place, and leads nowhere.
      s.expect(button("Bring up Drift by Null Island")).toBeDisabled();
      s.click(button("Show 1 more just found"));
      expectOrder(["Newcomer", "Plain", "Afterglow", "Lean", "Later"]);

      const { sleeve } = crateAt(1);
      assert(sleeve !== null);
      const afterglow = {
        ...sleeve,
        albumKey: near.albumKey,
        release: { ...sleeve.release, title: near.title },
      };
      s.click(button("Bring up Afterglow by Null Island"))
        .resolve(SetAside.make({ ...keyAt(0), next: near.albumKey }), keyAt(0))
        .loaded("crate", crateAt(1, { direction: lateNight, sleeve: afterglow }))
        .loaded("history", noVotes)
        .resolve(HtmlCommand.WaitForAnimations, { found: true })
        .expectMount(swipe)
        .mounted(RecordShown, { albumKey: near.albumKey });
      s.expect(HtmlLocator.role("dialog", { name: "Matches" })).toBeAbsent();
      s.expect(button("Show Afterglow, the record on top")).toExist();
    }),
  );

  it.effect("says once that the service is gone, and leads nowhere until it is back", () =>
    Effect.gen(function* () {
      const { steering } = crateAt(0);
      const answers = [dubAnswer(8, "Plain", [])];
      const s = yield* openedWith({ direction: lateNight, steering: { ...steering, answers } });
      s.loadFailed("crate", new StorageFailed({ operation: "read the crate" }));
      s.loadFailed("history", new StorageFailed({ operation: "read the votes" }));
      s.expect(HtmlLocator.role("alert")).toHaveCount(1);
      s.expect(button("Skip to it: Plain")).toBeDisabled();
    }),
  );

  it.effect("clears the direction next to the button, while the crate behind it has another one", () =>
    Effect.gen(function* () {
      const s = yield* openedWith({ direction: { ...lateNight, text: "dub" } });
      const jazz = { ...lateNight, text: "jazz" };
      s.click(like).resolve(CastVote, earlierVote);
      s.loaded("crate", crateAt(1, { direction: jazz })).loaded("history", noVotes);
      // The judged record is still on its way out, with what was asked for when it was up.
      s.expect(Locator.text("“dub”")).toExist().keepPending(HtmlCommand.WaitForAnimations);
      s.click(button("Clear"));
      assert.deepInclude(s.pending.at(-1)?.command.args, { text: null, replaces: "dub" });
      s.fail(SteerDig, new DirectionReplaced({ text: "jazz" })).loaded("history", noVotes);
      s.loaded("crate", crateAt(1, { direction: jazz }));
      s.resolve(HtmlCommand.WaitForAnimations, { found: true });
      s.expect(heading("Second")).toExist().expect(Locator.text("“jazz”")).toExist();
      s.expectMount(heldSwipe).mounted(RecordShown, keyAt(1)).subscription("CaughtUp", caughtUp);
      s.expectMount(swipe);
    }),
  );

  it.effect("does not say that nothing fits when what fits was put at the back", () =>
    Effect.gen(function* () {
      const { steering } = crateAt(0);
      const kept = [dubAnswer(8, "Plain", [])];
      const s = yield* openedWith({ direction: lateNight, steering: { ...steering, kept } });
      s.expect(Locator.text("This record is not a match · One match waits at the back")).toExist();
      s.click(button("See 1 match")).expectMount(FromTop({ text: lateNight.text }));
      s.expect(button("Bring up Plain by Null Island")).toHaveAttribute(
        "aria-describedby",
        "match-discogs/release/8",
      );
    }),
  );

  it.effect("promises nothing more for a direction once a dig only fills up the crate", () =>
    Effect.gen(function* () {
      const progress = { looked: 40, checked: 12, added: 8, isAnswering: false };
      const dig = { digging: true, last: null, nextTryAt: null, progress };
      const s = yield* openedWith({ direction: lateNight, dig });
      s.expect(Locator.text("This record is not a match · Nothing in the crate fits yet")).toExist();
      s.expect(Locator.text("Filling up the crate")).toExist();
    }),
  );

  it.effect("tells digging, a failed dig and a finished crate apart", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CratePageNoDeps, {});
      const empty = { sleeve: null, remaining: 0, total: 0 };
      const dig = { digging: true, last: null, progress: null, nextTryAt: null };
      s.loaded("history", noVotes)
        .loaded("crate", crateAt(2, { ...empty, dig }))
        .mounted(RecordShown, { albumKey: null });
      s.expect(heading("Digging…")).toExist();
      const last = {
        finishedAt: at,
        looked: 0,
        added: 0,
        problem: "Discogs is unavailable: it broke.",
        meaning: null,
      };
      s.loaded(
        "crate",
        crateAt(2, { ...empty, dig: { digging: false, progress: null, last, nextTryAt: at } }),
      );
      s.expect(Locator.text("Discogs is unavailable", { exact: false })).toExist();
      s.expect(button("Dig now")).toBeEnabled();
      s.loaded("crate", crateAt(2)).expect(heading("That’s the crate.")).toExist();
    }),
  );
});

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
        yield* play.click(button("Pass"));
        yield* play.expect(heading("That’s the crate.")).toExist();
        yield* play.click(button("Undo the last vote"));
        yield* play.expect(heading("Second")).toExist();
      }),
    );

    it.effect("plays nothing until asked, then lets the listener change the video and close it", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CratePage, {});
        yield* play.expect(heading("First")).toExist();
        yield* play.expect(HtmlLocator.role("combobox")).toBeAbsent();
        yield* play.click(button("Listen 2 videos"));
        yield* play.expect(Locator.text("1 / 2 · 1:01 · Side A")).toExist();
        yield* play.click(button("Try the next video"));
        yield* play.press("Escape");
        yield* play.expect(button("Listen 2 videos")).toExist();
        // Opening the player leaves the keys to the record, so a vote needs no mouse while it plays.
        yield* play.click(button("Listen 2 videos"));
        yield* play.expect(HtmlLocator.role("combobox")).toExist();
        yield* play.press("ArrowRight");
        yield* play.expect(heading("Second")).toExist();
      }),
    );

    it.effect("shows what it understood of a direction, and clears it", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CratePage, {});
        yield* play.click(button("Tune the dig"));
        yield* play.click(button("Japanese fusion"));
        const understood = Locator.text("Soundtrack · Italy · no Disco · for 12 more records");
        yield* play.expect(understood).toExist();
        yield* play.click(button("Clear"));
        yield* play.expect(understood).toBeAbsent();
      }),
    );

    it.effect("leaves the arrow keys to the wall of matches while it is open", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CratePage, {});
        yield* play.click(button("Tune the dig"));
        yield* play.click(button("Dub & roots"));
        yield* play.click(Locator.text("See 1 match"));
        yield* play.press("ArrowRight");
        yield* play.expectIgnored();
        yield* play.expect(button("Bring up Second by Null Island")).toExist();
        yield* play.click(button("Close"));
        yield* play.expect(heading("First")).toExist();
        yield* play.expect(undo).toBeDisabled();
      }),
    );

    it.effect("explains a held record, skips to the one that fits, and takes a direction back", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CratePage, {});
        yield* play.click(button("Tune the dig"));
        yield* play.click(button("Dub & roots"));
        yield* play.expect(Locator.text("See 1 match")).toExist();
        yield* play.click(button("Undo that change"));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Back to how it was.");
        yield* play.expect(button("Clear")).toBeAbsent();

        yield* play.click(button("Tune the dig"));
        yield* play.click(button("Dub & roots"));
        yield* play.click(button("Skip to it: Second"));
        yield* play.expect(heading("Second")).toExist();
        yield* play.expect(HtmlLocator.role("status")).toHaveText("First waits at the back of the crate.");
        yield* play.expect(Locator.text("This record fits: Soundtrack")).toExist();

        // Clearing by mistake is taken back too, with the votes the direction had left.
        yield* play.click(button("Clear"));
        yield* play.click(button("Undo that change"));
        yield* play.expect(Locator.text("for 12 more records", { exact: false })).toExist();
      }),
    );

    it.effect("answers the direction and each followed thread apart, and stops one", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CratePage, {});
        yield* play.click(button("More Dub"));
        yield* play.click(button("Tune the dig"));
        yield* play.click(button("Dub & roots"));
        // The first record is on the followed thread and is not what the direction asks for.
        yield* play.expect(Locator.text("See 1 match")).toExist();
        yield* play.expect(Locator.text("On this record")).toExist();
        yield* play.click(button("Skip to it: Second"));
        yield* play.expect(heading("Second")).toExist();
        yield* play.expect(Locator.text("This record fits: Soundtrack")).toExist();
        yield* play.expect(Locator.text("None in the crate yet")).toExist();
        yield* play.click(button("Stop following Dub"));
        yield* play.expect(Locator.text("None in the crate yet")).toBeAbsent();
        yield* play.expect(Locator.text("This record fits: Soundtrack")).toExist();
      }),
    );

    it.effect("offers the drummer as a rabbit hole, with the likes they lead back to", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CratePage, {});
        const drummer = button("Follow Ada Null");
        yield* play.expect(drummer).toHaveAttribute("aria-pressed", "false");
        yield* play.expect(Locator.text("drums · also on Zeroth and 1 more, which you liked")).toExist();
      }),
    );

    it.effect("shows the evidence on request, and follows a thread", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CratePage, {});
        yield* play.expect(Locator.text("Style: Dub")).toBeAbsent();
        yield* play.click(button("Why this record"));
        yield* play.expect(Locator.text("Style: Dub")).toExist();
        yield* play.click(button("More Dub"));
        yield* play.expect(button("More Dub")).toHaveAttribute("aria-pressed", "true");
      }),
    );
  },
);

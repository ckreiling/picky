import { assert, describe, it, layer } from "@effect/vitest";
import { AlbumKey, SleeveNotCurrent, StorageFailed, type Vote, VoteId } from "@picky/contracts";
import { Effect, Layer } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { CastVote } from "../src/commands/cast-vote.ts";
import { Refresh } from "../src/commands/refresh.ts";
import { SteerDig } from "../src/commands/steer-dig.ts";
import { SetAside } from "../src/commands/set-aside.ts";
import { SetThread } from "../src/commands/set-thread.ts";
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
const keyAt = (position: number) => ({
  albumKey: crateAt(position).sleeve?.albumKey ?? AlbumKey.make("none"),
});
const noVotes = { liked: 0, passed: 0, recent: [] };

/** A record that waits and has the tag. */
const dubAnswer = (id: number, title: string, guesses: ReadonlyArray<string>) => ({
  albumKey: AlbumKey.make(`discogs/release/${id}`),
  artist: "Null Island",
  title,
  match: {
    facts: ["Dub"],
    found: null,
    guesses,
    unheard: guesses.length === 0 ? ["late night"] : [],
    byMeaning: false,
  },
});

const opened = Effect.gen(function* () {
  const s = yield* HtmlScene.make(CratePageNoDeps, {});
  return s
    .loaded("crate", crateAt(0))
    .loaded("history", noVotes)
    .expectMount(swipe)
    .expectMount(Overlay({}))
    .mounted(RecordShown, keyAt(0));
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
        .expectMount(swipe)
        .expectMount(Overlay({}))
        .mounted(RecordShown, keyAt(0));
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
        .expectMount(swipe)
        .expectMount(Overlay({}))
        .mounted(RecordShown, keyAt(0));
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
        .expectMount(swipe)
        .expectMount(Overlay({}))
        .mounted(RecordShown, keyAt(0));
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
        .expectMount(swipe)
        .expectMount(Overlay({}))
        .mounted(RecordShown, keyAt(0));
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
      assert.deepStrictEqual(s.pending.at(-1)?.command.args, { text: "no disco", scope: "lasting" });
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
      const s = yield* HtmlScene.make(CratePageNoDeps, {});
      const reading = { ...noReading, search: "late night dub", styles: ["Dub"], moods: ["late night"] };
      const direction = { text: "late night dub", scope: "lasting", votesLeft: null, reading } as const;
      const answers = [
        dubAnswer(8, "Plain", []),
        dubAnswer(9, "Nocturne", ["late night (“Nocturne” in the title)"]),
      ];
      const { steering } = crateAt(0);
      const digging = { digging: true, last: null, nextTryAt: null };
      const busy = { ...digging, progress: { looked: 40, checked: 2, added: 0, isAnswering: true } };
      s.loaded("history", noVotes)
        .loaded("crate", crateAt(0, { direction, dig: busy }))
        .expectMount(swipe)
        .expectMount(Overlay({}))
        .mounted(RecordShown, keyAt(0));
      s.expect(Locator.text("Not this record · Digging for some… 40 looked at")).toExist();
      s.expect(Locator.text("Digging for more")).toBeAbsent();

      // The first one that fits is the next stop, wherever it is in the crate.
      s.loaded("crate", crateAt(0, { direction, steering: { ...steering, answers } }));
      s.expect(Locator.text("2 waiting fit, 1 with a mood guess")).toExist();
      s.expect(Locator.text("Dub · mood guess: late night (“Nocturne” in the title)")).toExist();
      s.expect(Locator.text("Next: Plain by Null Island")).toExist();
      s.expect(Locator.text("No search by meaning is set up", { exact: false })).toExist();

      // From a record that only fits by its tags, the next stop is one with a guess.
      const match = { facts: ["Dub"], found: null, guesses: [], unheard: ["late night"], byMeaning: false };
      s.loaded("crate", crateAt(0, { direction, steering: { ...steering, answers, match } }));
      s.expect(Locator.text("This record fits: Dub")).toExist();
      s.expect(Locator.text("Mood unknown: nothing says late night")).toExist();
      const next = AlbumKey.make("discogs/release/9");
      s.click(button("Try it"))
        .resolve(SetAside.make({ ...keyAt(0), next }), keyAt(0))
        .loaded("crate", crateAt(1, { direction }))
        .loaded("history", noVotes)
        .resolve(HtmlCommand.WaitForAnimations, { found: true })
        .expectMount(swipe)
        .mounted(RecordShown, keyAt(1));
      s.expect(heading("Second")).toExist();
    }),
  );

  it.effect("lists every find by meaning, however far back, and calls a mood alone a guess", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CratePageNoDeps, {});
      const reading = { ...noReading, search: "late night dub", styles: ["Dub"], moods: ["late night"] };
      const direction = { text: "late night dub", scope: "lasting", votesLeft: null, reading } as const;
      const plain = Array.from({ length: 10 }, (_, index) => dubAnswer(index + 10, `Plain ${index}`, []));
      const meant = {
        ...dubAnswer(30, "Afterglow", []),
        match: {
          facts: ["Dub"],
          found: null,
          guesses: ["close in meaning to “late night”"],
          unheard: [],
          byMeaning: true,
        },
      };
      const { steering } = crateAt(0);
      const filling = { looked: 40, checked: 12, added: 8, isAnswering: false };
      const dig = { digging: true, last: null, nextTryAt: null, progress: filling };
      s.loaded("history", noVotes)
        .loaded("crate", crateAt(0, { direction, steering: { ...steering, answers: [...plain, meant] } }))
        .expectMount(swipe)
        .expectMount(Overlay({}))
        .mounted(RecordShown, keyAt(0));
      s.expect(Locator.text("11 waiting fit, 1 found by meaning")).toExist();
      s.expect(Locator.text("Afterglow by Null Island")).toExist();
      s.expect(Locator.text("Plain 7 by Null Island"))
        .toExist()
        .expect(Locator.text("Plain 8 by Null Island"))
        .toBeAbsent();
      s.expect(Locator.text("2 more come up after these.")).toExist();

      const guess = { ...meant, match: { ...meant.match, facts: [] } };
      s.loaded("crate", crateAt(0, { direction, steering: { ...steering, answers: [guess] } }));
      s.expect(Locator.text("1 waiting may fit, 1 found by meaning")).toExist();
      s.expect(Locator.text("2 to go · 1 may fit")).toExist();

      // A find by plain words is a guess, but not at a mood that nobody asked for.
      const loose = {
        ...meant,
        match: {
          ...meant.match,
          facts: [],
          guesses: [],
          found: "a search for “piano” found it",
          byMeaning: false,
        },
      };
      const named = dubAnswer(31, "Piano", []);
      s.loaded("crate", crateAt(0, { direction, steering: { ...steering, answers: [named, loose] } }));
      s.expect(Locator.text("1 waiting fits, 1 may fit")).toExist();
      s.expect(Locator.text("A guess: a search for “piano” found it")).toExist();
      s.loaded(
        "crate",
        crateAt(0, { direction, steering: { ...steering, answers: [loose], match: named.match } }),
      );
      s.expect(Locator.text("Closer to the mood", { exact: false })).toBeAbsent();

      // What is left of the dig is not for the direction, so nothing promises more for it.
      s.loaded("crate", crateAt(0, { direction, dig }));
      s.expect(Locator.text("Not this record · Nothing in the crate fits yet")).toExist();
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

    it.effect("explains a held record, skips to the one that fits, and takes a direction back", () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(CratePage, {});
        yield* play.click(button("Tune the dig"));
        yield* play.click(button("Dub & roots"));
        yield* play.expect(Locator.text("1 waiting fits")).toExist();
        yield* play.click(button("Undo that change"));
        yield* play.expect(HtmlLocator.role("status")).toHaveText("Back to how it was.");
        yield* play.expect(button("Clear")).toBeAbsent();

        yield* play.click(button("Tune the dig"));
        yield* play.click(button("Dub & roots"));
        yield* play.click(button("Skip to it"));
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
        yield* play.expect(Locator.text("1 waiting fits")).toExist();
        yield* play.expect(Locator.text("On this record")).toExist();
        yield* play.click(button("Skip to it"));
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

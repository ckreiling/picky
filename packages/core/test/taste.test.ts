import { assert, describe, it } from "@effect/vitest";
import {
  albumKeyOf,
  CRATE_VOTES,
  type Credit,
  type Direction,
  isMoodGuessed,
  type Release,
  ReleaseId,
  type ThreadRef,
  type Verdict,
  VoteId,
} from "@picky/contracts";

import { readCollection } from "../src/collection.ts";
import {
  arrangeCrate,
  chooseCandidates,
  correctNotes,
  isAsSearched,
  isVinylAlbum,
} from "../src/crate-order.ts";
import { readDirection } from "../src/direction.ts";
import { fixturePicks } from "../src/fixture.ts";
import { type Found, writeNote } from "../src/notes.ts";
import { describeQuery, planDig, type SearchPath } from "../src/plan.ts";
import {
  judgementOf,
  knownAlbums,
  type Listener,
  settleStances,
  threadsFor,
  trailsOf,
  type Waiting,
} from "../src/taste.ts";
import { instrumentOf, isOn, isPlayer, peopleOf, threadsOf } from "../src/threads.ts";

const player = (artistId: number, name: string, role = "Drums"): Credit => ({
  artistId,
  name,
  role,
  tracks: null,
});

const release = (id: number, changes: Partial<Release> = {}): Release => ({
  source: { _tag: "Discogs", releaseId: ReleaseId.make(id), masterId: id * 10 },
  artist: `Artist ${id}`,
  title: `Album ${id}`,
  year: 1978,
  country: "Japan",
  label: null,
  catalogNumber: null,
  pressing: "Vinyl, LP, Album",
  genres: [],
  styles: ["Fusion"],
  coverUrl: null,
  videos: [],
  credits: [],
  leaders: [],
  ...changes,
});

const foundBy = (changes: Partial<Found> = {}): Found => ({
  lane: "close",
  query: "fusion",
  seeds: [],
  direction: null,
  thread: null,
  own: null,
  byMeaning: false,
  meantFor: null,
  ...changes,
});

const sleeve = (record: Release, changes: Partial<Found> = {}, isAside = false): Waiting => {
  const found = foundBy(changes);
  return {
    albumKey: albumKeyOf(record.source),
    release: record,
    note: "",
    evidence: [],
    lane: found.lane,
    origin: { ...found, score: 0 },
    isAside,
  };
};

const judged = (verdict: Verdict, record: Release, voteId = 1) => ({
  voteId: VoteId.make(voteId),
  albumKey: albumKeyOf(record.source),
  verdict,
  release: record,
});

const listener = (changes: Partial<Listener> = {}): Listener => ({
  votes: [],
  waiting: [],
  grounded: 0,
  stances: [],
  direction: null,
  owned: [],
  digs: 0,
  ...changes,
});

const direct = (text: string): Direction => ({
  text,
  scope: "lasting",
  reading: readDirection(text),
  votesLeft: null,
});

const style = (name: string): ThreadRef => ({ id: `style:${name.toLowerCase()}`, kind: "style", name });

const path: SearchPath = { lane: "close", query: { text: "fusion", depth: "wanted", limit: 5 } };

describe("a direction in plain words", () => {
  it("finds the styles, countries and years, and keeps refusals out of the search", () => {
    const reading = readDirection("Italian soundtracks from the late 70s, no disco");
    assert.deepInclude(reading, {
      styles: ["Soundtrack"],
      genres: [],
      moods: [],
      countries: ["Italy"],
      years: { from: 1976, to: 1979 },
      avoid: ["Disco"],
    });
    assert.notInclude(reading.search.toLowerCase(), "disco");
  });

  it("keeps what a direction is about when it also asks for rare records", () => {
    assert.deepInclude(readDirection("Rare Japanese fusion from the 70s, no disco"), {
      styles: ["Fusion"],
      genres: [],
      moods: [],
      countries: ["Japan"],
      years: { from: 1970, to: 1979 },
      avoid: ["Disco"],
      deep: true,
    });
    assert.deepInclude(readDirection("less obvious Italian soundtracks"), {
      styles: ["Soundtrack"],
      countries: ["Italy"],
      deep: true,
    });
    assert.deepInclude(readDirection("something less familiar"), { search: "", deep: true });
  });

  it("does not take the word 'us' for the country, or part of a style for another", () => {
    assert.deepStrictEqual(readDirection("surprise us").countries, []);
    assert.deepStrictEqual(readDirection("dub techno").styles, ["Dub Techno"]);
  });

  it("lets 'deeper cuts' stand alone, and then looks deeper everywhere", () => {
    const direction = direct("Deeper cuts");
    assert.isTrue(direction.reading.deep);
    const asked = listener({ direction, votes: [judged("like", release(1))] });
    const close = planDig(asked, judgementOf(asked)).filter(({ seed }) => seed !== undefined);
    assert.isTrue(close.some(({ query }) => query.depth === "deep"));
  });
});

describe("many followed threads", () => {
  it("take turns, and the newest is always looked for", () => {
    const stances = ["Dub", "Modal", "Samba", "Folk", "Cumbia"].map((name) => ({
      thread: { id: `style:${name.toLowerCase()}`, kind: "style" as const, name },
      stance: "more" as const,
    }));
    const searched = [0, 1].map((digs) => {
      const following = listener({ stances, digs });
      return planDig(following, judgementOf(following)).flatMap(({ lane, thread }) =>
        lane === "asked" && thread !== undefined ? [thread.name] : [],
      );
    });
    assert.deepStrictEqual(searched, [
      ["Dub", "Modal", "Samba"],
      ["Dub", "Folk", "Cumbia"],
    ]);
  });

  it("do so when they are explored as well", () => {
    const stances = ["Dub", "Modal", "Samba"].map((name) => ({
      thread: { id: `style:${name.toLowerCase()}`, kind: "style" as const, name },
      stance: "explore" as const,
    }));
    const explored = [0, 1].flatMap((digs) => {
      const exploring = listener({ stances, digs });
      return planDig(exploring, judgementOf(exploring)).map(({ thread }) => thread?.name);
    });
    assert.includeMembers(explored, ["Dub", "Modal", "Samba"]);
  });
});

describe("a style with a refusal in its name", () => {
  it("is asked for, and can still be refused", () => {
    for (const text of ["No Wave from Japan", "no-wave, japanese"]) {
      assert.deepInclude(readDirection(text), { styles: ["No Wave"], countries: ["Japan"], avoid: [] }, text);
    }
    assert.deepInclude(readDirection("Japanese punk, no No Wave"), { styles: ["Punk"], avoid: ["No Wave"] });
    assert.deepInclude(readDirection("punk but no new wave"), { styles: ["Punk"], avoid: ["New Wave"] });
  });
});

describe("a decade", () => {
  it("is read in each of its spellings", () => {
    for (const text of [
      "late 70s",
      "late '70s",
      "late ’70s",
      "late 70’s",
      "late-1970s",
      "the late seventies",
    ]) {
      assert.deepStrictEqual(readDirection(text).years, { from: 1976, to: 1979 }, text);
    }
    for (const mark of ["'", "’", "‘", "ʼ", "´", "`"])
      for (const text of [`late ${mark}70s`, `late 70${mark}s`, `late 1970${mark}s`])
        assert.deepStrictEqual(readDirection(text).years, { from: 1976, to: 1979 }, text);
  });
});

describe("ranking", () => {
  it("prefers what was liked, and moves with what the listener says about a thread", () => {
    const votes = [judged("like", release(1, { styles: ["Dub"] }))];
    const dub = release(2, { styles: ["Dub"], country: "France" });
    const folk = release(3, { styles: ["Folk"], country: "France" });
    const plain = judgementOf(listener({ votes }));
    assert.isAbove(plain.score(dub), plain.score(folk));

    const steered = judgementOf(
      listener({
        votes,
        stances: [
          { thread: style("Dub"), stance: "less" },
          { thread: style("Folk"), stance: "more" },
        ],
      }),
    );
    assert.isBelow(steered.score(dub), steered.score(folk));
    const paused = judgementOf(listener({ votes, stances: [{ thread: style("Dub"), stance: "pause" }] }));
    assert.isTrue(paused.isUnwanted(dub));
  });

  it("does not turn against a style because of one pass", () => {
    const votes = [judged("pass", release(2), 2), judged("like", release(1), 1)];
    const { score } = judgementOf(listener({ votes }));
    assert.isAbove(score(release(3)), score(release(4, { styles: ["Folk"], country: "France" })));
  });

  it("leaves the record on screen alone and separates two by one artist", () => {
    const [front, a, b, c] = [
      release(1, { styles: ["Folk"] }),
      release(2, { artist: "Same", styles: ["Dub"] }),
      release(3, { artist: "Same", styles: ["Dub"] }),
      release(4, { styles: ["Folk"] }),
    ];
    const waiting = [front, c, a, b].map((record) => sleeve(record));
    const wants = listener({ waiting, direction: direct("dub") });
    const { order, remove } = arrangeCrate(wants, judgementOf(wants));
    assert.deepStrictEqual(
      order,
      [a, c, b].map(({ source }) => albumKeyOf(source)),
    );
    assert.deepStrictEqual(remove, []);
  });

  it("puts what answers a direction before what is only on a followed thread, however strong", () => {
    const kite: ThreadRef = { id: "label:paper kite", kind: "label", name: "Paper Kite" };
    const ada: ThreadRef = { id: "player:7", kind: "player", name: "Ada Example" };
    const front = release(1, { styles: ["Folk"] });
    const followed = release(2, {
      styles: ["Folk"],
      label: "Paper Kite",
      credits: [player(7, "Ada Example")],
    });
    const plain = release(3, { styles: ["Folk"] });
    const dubs = [release(4, { styles: ["Dub"] }), release(5, { styles: ["Dub"] })];
    const waiting = [front, followed, plain, ...dubs].map((record) => sleeve(record));
    const stances = [kite, ada].map((thread) => ({ thread, stance: "more" as const }));
    const asked = listener({ waiting, stances, direction: direct("dub") });
    const keys = arrangeCrate(asked, judgementOf(asked)).order;
    assert.sameMembers(
      keys.slice(0, 2),
      dubs.map(({ source }) => albumKeyOf(source)),
    );
    assert.strictEqual(keys[2], albumKeyOf(followed.source));

    // Without a direction, following is what was asked for, also against a style that is liked a lot.
    const votes = [20, 21, 22, 23].map((id) => judged("like", release(id, { styles: ["Folk"] }), id));
    const lone = release(6, { styles: ["Techno"], label: "Paper Kite", country: "Peru" });
    const following = listener({
      votes,
      waiting: [front, plain, lone].map((record) => sleeve(record)),
      stances: [{ thread: kite, stance: "more" }],
    });
    assert.strictEqual(arrangeCrate(following, judgementOf(following)).order[0], albumKeyOf(lone.source));
  });

  it("says anew why the record on screen is there when it answers a request, and again when that ends", () => {
    const front = sleeve(release(1, { styles: ["Dub"], country: "Jamaica" }), { lane: "start" });
    const asked = listener({ waiting: [front], direction: direct("Jamaican dub") });
    const [asAnswer] = arrangeCrate(asked, judgementOf(asked)).notes;
    assert(asAnswer !== undefined);
    assert.strictEqual(asAnswer.lane, "asked");
    assert.include(asAnswer.note, "Dub released in Jamaica, as you asked");

    const cleared = listener({ waiting: [{ ...front, ...asAnswer }] });
    const [asBefore] = arrangeCrate(cleared, judgementOf(cleared)).notes;
    assert.strictEqual(asBefore?.lane, "start");
    // Without a request in play, a note that is being read does not change.
    const plain = listener({ waiting: [front] });
    assert.deepStrictEqual(arrangeCrate(plain, judgementOf(plain)).notes, []);
  });

  it("puts what the listener set aside last, and one more by a liked artist behind a discovery", () => {
    const votes = [judged("like", release(1, { artist: "Same", leaders: [{ artistId: 5, name: "Same" }] }))];
    const again = release(3, { artist: "Same", leaders: [{ artistId: 5, name: "Same" }] });
    const waiting = [sleeve(release(2)), sleeve(release(5), {}, true), sleeve(again), sleeve(release(4))];
    const wants = listener({ votes, waiting });
    assert.deepStrictEqual(
      arrangeCrate(wants, judgementOf(wants)).order,
      [release(4), again, release(5)].map(({ source }) => albumKeyOf(source)),
    );
  });

  it("takes out what the listener now refuses or owns", () => {
    const waiting = [
      release(1),
      release(2, { styles: ["Disco"] }),
      release(3, { artist: "Null Island (2)", title: "Zero!" }),
    ].map((record) => sleeve(record));
    const told = listener({
      waiting,
      direction: direct("no disco"),
      owned: [{ releaseId: 999, artist: "Null Island", title: "Zero", label: null }],
    });
    const { order, remove } = arrangeCrate(told, judgementOf(told));
    assert.deepStrictEqual(order, []);
    assert.strictEqual(remove.length, 2);
  });
});

describe("a request that rules out what is already there", () => {
  const both = release(1, { styles: ["Fusion", "Disco"] });

  it("is not answered by a record that has what it leaves out", () => {
    const asked = listener({ direction: direct("Japanese fusion, no disco") });
    const judgement = judgementOf(asked);
    assert.isFalse(judgement.fits(sleeve(both)));
    assert.isTrue(judgement.fits(sleeve(release(2))));
    const { note } = writeNote(both, foundBy(), asked, judgement);
    assert.match(note, /^This was here before you asked to leave out records like it\./);
  });

  it("keeps a record that the listener set aside", () => {
    const waiting = [sleeve(release(2)), sleeve(both, {}, true), sleeve(release(3, { styles: ["Disco"] }))];
    const asked = listener({ waiting, direction: direct("Japanese fusion, no disco") });
    const { order, remove } = arrangeCrate(asked, judgementOf(asked));
    assert.deepStrictEqual(order, [albumKeyOf(both.source)]);
    assert.strictEqual(remove.length, 1);
  });

  it("says something else again once the request is gone, also on the record being read", () => {
    const asked = listener({ direction: direct("Japanese fusion, no disco") });
    const ruledOut = writeNote(both, foundBy(), asked, judgementOf(asked));
    const cleared = listener({ waiting: [{ ...sleeve(both), ...ruledOut }] });
    const [rewritten] = arrangeCrate(cleared, judgementOf(cleared)).notes;
    assert.isDefined(rewritten);
    assert.notInclude(rewritten?.note ?? "", "before you asked");
  });
});

const leads = (changes: Partial<Release>, name: string) =>
  peopleOf(release(1, { credits: [player(7, name)], ...changes })).find(({ artistId }) => artistId === 7)
    ?.leads;

describe("whose name is on the cover", () => {
  it("is not someone whose name is only part of another", () => {
    assert.isFalse(leads({ artist: "Joanna", leaders: [{ artistId: 8, name: "Joanna" }] }, "Ann"));
    assert.isFalse(leads({ artist: "Ann Example", leaders: [] }, "Ann"));
    // Two people can have one name. The ids tell them apart.
    assert.isFalse(leads({ artist: "Ann", leaders: [{ artistId: 8, name: "Ann" }] }, "Ann"));
  });

  it("is the leader, one of several, or someone a band is called after", () => {
    assert.isTrue(leads({ artist: "Ann", leaders: [{ artistId: 7, name: "Ann" }] }, "Ann"));
    assert.isTrue(leads({ artist: "Joanna & Ann", leaders: [] }, "Ann"));
    const trio = { artistId: 8, name: "Ada Example Trio" };
    assert.isTrue(leads({ artist: trio.name, leaders: [trio] }, "Ada Example"));
  });
});

const answerTo = (text: string, record: Release) => {
  const asked = listener({ waiting: [sleeve(record)], direction: direct(text) });
  const judgement = judgementOf(asked);
  const [front] = asked.waiting;
  return front !== undefined && judgement.fits(front)
    ? (arrangeCrate(asked, judgement).notes[0]?.note ?? "")
    : undefined;
};

describe("a request for a name", () => {
  const record = release(1, {
    artist: "The Lantern Quartet = 灯四重奏",
    title: "Été at Sea",
    label: "Paper Kite",
    credits: [player(7, "Ada Example", "Congas")],
  });

  it("is answered by a record that was already there, which says where the name is", () => {
    assert.match(answerTo("The Lantern Quartet", record) ?? "", /This one is by The Lantern Quartet\./);
    assert.match(answerTo("灯四重奏", record) ?? "", /This one is by/);
    assert.match(answerTo("ete at sea", record) ?? "", /This one is called Été at Sea\./);
    assert.match(answerTo("records on Paper Kite", record) ?? "", /This one is on Paper Kite\./);
    assert.match(answerTo("Ada Example", record) ?? "", /Here Ada Example is credited with congas/);
    assert.match(answerTo("Lantern Quartet Été at Sea", record) ?? "", /This is Été at Sea by The Lantern/);
  });

  it("puts more by the artist who was asked for next, instead of keeping them apart", () => {
    const by = [1, 2, 3].map((id) => sleeve(release(id, { artist: "Can", styles: ["Krautrock"] })));
    const other = sleeve(release(4));
    const [front, ...more] = by;
    assert.isDefined(front);
    const waiting = front === undefined ? [] : [front, other, ...more];
    const asked = listener({ waiting, direction: direct("Can") });
    const { order } = arrangeCrate(asked, judgementOf(asked));
    assert.deepStrictEqual(
      order,
      [...more, other].map(({ albumKey }) => albumKey),
    );
  });

  it("takes a year or a place for what it is, whatever a title says", () => {
    const real = sleeve(release(2, { year: 1978, country: "Japan" }));
    const live = sleeve(release(3, { title: "Live in 1978", artist: "Japan", year: 2022, country: "UK" }));
    for (const text of ["records from 1978", "records from Japan"]) {
      const judgement = judgementOf(listener({ direction: direct(text) }));
      assert.isTrue(judgement.fits(real));
      assert.isFalse(judgement.fits(live));
    }
  });

  it("finds a title that is a number, but not a year", () => {
    assert.match(answerTo("21", release(1, { title: "21" })) ?? "", /This one is called 21\./);
    for (const title of [
      "The 70s",
      "Late ’70s",
      "late '70s",
      "The ‘70s",
      "Mid to Late 70s",
      "Late Seventies",
      "The Early Seventies",
      "Late 70's",
      "1975",
    ]) {
      assert.isUndefined(answerTo(title, release(1, { title, year: 1999 })), title);
    }
  });

  it("finds a title with a style in it, before what is only in that style", () => {
    const theme = release(1, { title: "Copper Kettle Theme", styles: ["Jazz-Funk"] });
    assert.match(answerTo("Copper Kettle Theme", theme) ?? "", /This one is called Copper Kettle Theme\./);
    const ferry = sleeve(release(2, { title: "Night Ferry Dub", styles: ["Dub"] }));
    const dub = sleeve(release(3, { title: "Other", styles: ["Dub"] }));
    const asked = listener({
      waiting: [sleeve(release(4)), dub, ferry],
      direction: direct("Night Ferry Dub"),
    });
    assert.strictEqual(arrangeCrate(asked, judgementOf(asked)).order[0], ferry.albumKey);
    assert.isTrue(planDig(asked, judgementOf(asked)).some(({ isName }) => isName === true));
    // A plain style stays a style, whatever a title says.
    assert.match(answerTo("dub", ferry.release) ?? "", /^Dub, as you asked\./);
  });

  it("is not answered by a part of the name, or by words that name nothing", () => {
    assert.isUndefined(answerTo("Lantern Orchestra", record));
    assert.isUndefined(answerTo("🎷", record));
    assert.strictEqual(readDirection("🎷").search, "");
  });
});

const joanna = (id: number, artistId: number, labelId: number) =>
  release(id, {
    artist: "Joanna",
    leaders: [{ artistId, name: "Joanna" }],
    label: "Sunshine",
    labelId,
    styles: [`Style ${id}`],
  });

const oldStance = (kind: "artist" | "label", name: string) => ({
  thread: { id: `${kind}:${name.toLowerCase()}`, kind, name },
  stance: "more" as const,
});

describe("two of one name", () => {
  const mine = joanna(1, 1, 10);
  const [followed, label] = threadsOf(mine).filter(({ kind }) => kind === "artist" || kind === "label");

  it("are told apart by id, and matched by name where there is none", () => {
    for (const thread of [followed, label]) {
      assert.isDefined(thread);
      if (thread === undefined) continue;
      assert.isTrue(isOn(joanna(2, 1, 10), thread));
      assert.isFalse(isOn(joanna(2, 2, 20), thread));
      const { labelId: _, ...searched } = joanna(2, 2, 20);
      assert.isTrue(isOn({ ...searched, leaders: [] }, thread));
    }
    const told = listener({ votes: [judged("like", mine)] });
    assert.notInclude(writeNote(joanna(2, 2, 20), foundBy(), told, judgementOf(told)).note, "same label");
  });

  it("take over what an older version kept under the name, unless both are liked", () => {
    const stances = [oldStance("artist", "Joanna"), oldStance("label", "none")];
    const one = settleStances(stances, [judged("like", mine)]);
    assert.deepStrictEqual(
      one.map(({ thread }) => thread),
      followed === undefined ? [] : [followed],
    );
    const both = [judged("like", mine), judged("like", joanna(2, 2, 20), 2)];
    assert.strictEqual(settleStances(stances, both)[0]?.thread.id, "artist:joanna");
  });

  it("leave a choice alone when the other one is passed", () => {
    const stances = [oldStance("artist", "Joanna")];
    const other = judged("pass", joanna(2, 2, 20), 2);
    assert.strictEqual(settleStances(stances, [other])[0]?.thread.id, "artist:joanna");
    assert.deepStrictEqual(settleStances(stances, [other, judged("like", mine)])[0]?.thread, followed);
  });

  it("offer the choice that was made on a record that only has the name", () => {
    assert(label !== undefined && followed !== undefined);
    const stances = [label, followed].map((thread) => ({ thread, stance: "more" as const }));
    const told = listener({ stances });
    const { labelId: _, ...older } = joanna(3, 1, 10);
    const trails = trailsOf({ ...older, leaders: [] }, told, judgementOf(told));
    for (const thread of [label, followed]) {
      assert.deepInclude(trails.find((trail) => trail.thread.kind === thread.kind) ?? {}, {
        thread,
        stance: "more",
      });
    }
  });

  it("do not hide each other from a search, which has no ids", () => {
    const other = threadsOf(joanna(2, 2, 20)).find(({ kind }) => kind === "artist");
    assert(followed !== undefined && other !== undefined);
    const paused = { thread: other, stance: "pause" as const };
    const { labelId: _, ...rest } = joanna(3, 1, 10);
    const searched = { ...rest, leaders: [] };
    assert.isTrue(judgementOf(listener({ stances: [paused] })).isUnwanted(searched));
    const judgement = judgementOf(listener({ stances: [paused, { thread: followed, stance: "more" }] }));
    assert.isFalse(judgement.isUnwanted(searched));
    assert.isTrue(judgement.isUnwanted(joanna(4, 2, 20)));
    assert.isFalse(judgement.isUnwanted(joanna(5, 1, 10)));
  });

  it("count what is owned for the one that is liked", () => {
    const owned = [{ releaseId: 9, artist: "Joanna", title: "Owned", label: null }];
    const threads = threadsFor(listener({ owned, votes: [judged("like", mine)] }));
    assert.deepInclude(
      threads.find(({ thread }) => thread.kind === "artist"),
      { liked: 1, owned: 1 },
    );
  });
});

describe("what an older version stored", () => {
  it("is put right in the note of a like too, from what was liked before it", () => {
    const seed = release(1, { title: "Seed", label: "none", styles: ["Dub"] });
    const liked = release(2, { label: "none", styles: ["Dub"] });
    const votes = [judged("like", release(3), 3), judged("like", liked, 2), judged("like", seed, 1)];
    const old = {
      ...sleeve(liked, { query: "label: none, Dub" }),
      note: "none put out Seed.",
      voteId: VoteId.make(2),
    };
    // What it was found for is told as it was, whether or not that is still asked for.
    const asked = { ...sleeve(liked, { lane: "asked", direction: "dub" }), voteId: VoteId.make(1) };
    const [told] = correctNotes([asked], listener({ votes }));
    assert.match(told?.note ?? "", /^Dub, as you asked\./);
    assert.include(told?.evidence ?? [], "Your direction: dub");
    // It was liked for a later request than the one it was found for. That stays, and so does the origin.
    const later = { ...asked, evidence: ["Your direction: late night dub", "Matches: Dub"] };
    const [again] = correctNotes([later], listener({ votes }));
    assert.include(again?.evidence ?? [], "Your direction: late night dub");
    assert.strictEqual(again?.found.direction, "dub");
    // The version before this one wrote that only in the evidence.
    const evidence = ["Your direction: dub", "Matches: Dub"];
    const before = { ...sleeve(liked, { lane: "asked" }), evidence, voteId: VoteId.make(1) };
    assert.match(correctNotes([before], listener({ votes }))[0]?.note ?? "", /^Dub, as you asked\./);
    const followed = { ...before, evidence: ["You follow: Dub"] };
    assert.match(correctNotes([followed], listener({ votes }))[0]?.note ?? "", /^You follow Dub\./);
    const joint = { ...liked, artist: "Ada, Bea" };
    const byOne = { ...before, release: joint, evidence: ["You follow: Ada"] };
    const [ofAda] = correctNotes([byOne], listener({ votes }));
    assert.match(ofAda?.note ?? "", /^You follow Ada\./);
    assert.deepInclude(ofAda?.found.thread, { kind: "artist", name: "Ada" });
    const [note] = correctNotes([old], listener({ votes }));
    assert.match(note?.note ?? "", /^You liked Seed\. This one shares Dub/);
    assert.notMatch([note?.note, ...(note?.evidence ?? [])].join(" "), /none/);
  });

  it("does not bring back the catalog's word for no label", () => {
    const thread = { id: "label:none", kind: "label", name: "none" } as const;
    for (const query of ["label: none", "label: none, Fusion"]) {
      const waiting = [sleeve(release(1), { lane: "asked", query, thread })];
      const told = listener({ waiting });
      const [note] = arrangeCrate(told, judgementOf(told), "unread").notes;
      assert.isDefined(note);
      assert.notMatch([note?.note, ...(note?.evidence ?? [])].join(" "), /(?::|for) none/);
    }
  });

  it("does not keep a handwritten note that was replaced since", () => {
    const [pick] = fixturePicks;
    assert(pick !== undefined);
    const own = { note: "The oldest record here.", evidence: [] };
    const waiting = [{ ...pick.sleeve, ...own, origin: { ...pick.origin, own }, isAside: false }];
    const told = listener({ waiting });
    const [note] = arrangeCrate(told, judgementOf(told), "unread").notes;
    assert.strictEqual(note?.note, pick.sleeve.note);
  });
});

describe("a role", () => {
  it("is playing only by what stands outside the brackets", () => {
    const plays = (role: string) => isPlayer(player(7, "Ada Example", role));
    for (const role of ["Engineer [Drums, Bass]", "Vocal Arranger", "Horns Arranged By"]) {
      assert.isFalse(plays(role), role);
    }
    const role = "Engineer [Drums], Synthesizer [Moog, ARP], Producer";
    assert.isTrue(plays(role));
    assert.strictEqual(instrumentOf(player(7, "Ada Example", role)), "synthesizer");
  });
});

describe("where a record was released", () => {
  it("is not said to be where it was pressed", () => {
    const told = listener();
    const { note } = writeNote(release(1, { country: "Worldwide" }), foundBy(), told, judgementOf(told));
    assert.match(note, /1978 worldwide release/);
    assert.notMatch(note, /press/);
  });
});

describe("credits for nobody in particular", () => {
  it("connect nothing", () => {
    const nobody = { credits: [player(355, "Unknown Artist")] };
    const told = listener({ votes: [judged("like", release(1, { ...nobody, title: "Seed" }))] });
    const next = release(2, { ...nobody, styles: ["Folk"] });
    assert.isEmpty(peopleOf(next).filter(({ artistId }) => artistId === 355));
    assert.notMatch(writeNote(next, foundBy(), told, judgementOf(told)).note, /Seed|Unknown/);
  });
});

describe("a direction next to a thread that is followed", () => {
  it("is not answered by the thread alone", () => {
    const kite = release(1, { label: "Kite" });
    const thread = threadsOf(kite).find(({ kind }) => kind === "label");
    assert(thread !== undefined);
    const stances = [{ thread, stance: "more" as const }];
    const directed = judgementOf(listener({ stances, direction: direct("dub") }));
    assert.isFalse(directed.answers(sleeve(kite)));
    assert.isTrue(directed.answers(sleeve(release(2, { styles: ["Dub"] }))));
    // It is still wanted, and leaving something out does not change what is looked for.
    assert.isTrue(directed.fits(sleeve(kite)));
    assert.isTrue(judgementOf(listener({ stances })).answers(sleeve(kite)));
    assert.isTrue(judgementOf(listener({ stances, direction: direct("no dub") })).answers(sleeve(kite)));
  });
});

describe("two who lead a record together", () => {
  const ada = { artistId: 1, name: "Ada" };
  const solo = release(1, { artist: "Ada", leaders: [ada] });
  const both = release(2, { artist: "Ada, Bea", leaders: [ada, { artistId: 2, name: "Bea" }] });

  it("are not both said to be on a record by one of them", () => {
    const told = listener({ votes: [judged("like", solo)] });
    const { evidence, note } = writeNote(both, foundBy(), told, judgementOf(told));
    assert.match(note, /another one by Ada, here with Bea/);
    assert.include(evidence, "Same artist: Ada");
    const trail = trailsOf(both, told, judgementOf(told)).find(({ thread }) => thread.kind === "artist");
    assert.deepStrictEqual(trail?.liked, []);
  });
});

const credited = (role: string) => release(2, { credits: [player(7, "Ada Example", role)] });

describe("a find that connects to nothing", () => {
  it("is not taken when the musician only engineered it", () => {
    const credit = { artistId: 7, name: "Ada Example" };
    const byPlayer: SearchPath = { ...path, query: { ...path.query, credit } };
    assert.isFalse(isAsSearched(credited("Engineer"), byPlayer));
    assert.isTrue(isAsSearched(credited("Congas"), byPlayer));
  });

  it("says which like the search began at, not that it is from the opening crate", () => {
    const seed = release(1, { title: "Seed", styles: ["Folk"] });
    const told = listener({ votes: [judged("like", seed)] });
    const found = foundBy({ seeds: [albumKeyOf(seed.source)] });
    const note = writeNote(release(2), found, told, judgementOf(told));
    assert.match(note.note, /^A search that began at Seed, which you liked, led here/);
    assert.strictEqual(note.lane, "close");
  });
});

describe("choosing what to look at", () => {
  it("skips what was judged, in any pressing, and takes turns between paths", () => {
    const known = release(1);
    const repress: Release = {
      ...known,
      source: { _tag: "Discogs", releaseId: ReleaseId.make(50), masterId: null },
    };
    const single = release(9, { pressing: 'Vinyl, 7", Single' });
    const votes = [judged("pass", known)];
    const chosen = chooseCandidates(
      [
        { path, releases: [repress, single, release(2), release(3)] },
        { path: { ...path, lane: "wildcard" }, releases: [release(4)] },
      ],
      listener({ votes }),
      judgementOf(listener({ votes })),
      2,
    );
    assert.deepStrictEqual(
      chosen.map((candidate) => candidate.release.title),
      ["Album 2", "Album 4"],
    );
  });

  it("follows a musician away from the leader, however a search spells that leader", () => {
    const votes = [judged("like", release(1, { artist: "Masayoshi Takanaka" }))];
    const line = [
      release(2, { artist: "Masayoshi Takanaka = 高中正義" }),
      release(3, { artist: "Takanaka = 高中正義" }),
      release(4, { artist: "高中正義" }),
      release(5, { artist: "Hiroshi Sato" }),
    ];
    const credit = { artistId: 7, name: "Ada Example" };
    const byPlayer: SearchPath = { ...path, query: { ...path.query, credit } };
    const told = listener({ votes });
    const choose = (by: SearchPath) =>
      chooseCandidates([{ path: by, releases: line }], told, judgementOf(told), 9).map(
        (chosen) => chosen.release.source.releaseId,
      );
    assert.deepStrictEqual(choose(byPlayer), [ReleaseId.make(5)]);
    // Other paths may bring one more by the leader, and not three.
    assert.strictEqual(choose(path).length, 2);
  });

  it("takes only vinyl, and only what a followed thread is about", () => {
    const cd = release(1, { pressing: "CD, Album" });
    const unnamed = release(2, { pressing: "Album" });
    assert.deepStrictEqual(
      chooseCandidates([{ path, releases: [cd, release(3)] }], listener(), judgementOf(listener()), 9).map(
        ({ release: { source } }) => source.releaseId,
      ),
      [ReleaseId.make(3)],
    );
    assert.deepStrictEqual([cd, unnamed, release(3)].map(isVinylAlbum), [false, false, true]);

    const label: SearchPath = {
      ...path,
      lane: "asked",
      thread: { id: "label:paper kite", kind: "label", name: "Paper Kite" },
    };
    assert.isTrue(isAsSearched(release(4, { label: "Paper Kite" }), label));
    assert.isFalse(isAsSearched(release(4, { label: "Quai Neuf" }), label));
    const artist: SearchPath = {
      ...path,
      lane: "asked",
      thread: { id: "artist:can", kind: "artist", name: "Can" },
    };
    assert.isTrue(isAsSearched(release(5, { artist: "Can, Someone" }), artist));
    assert.isFalse(isAsSearched(release(5, { artist: "Canned Goods" }), artist));
  });

  it("keeps two self-titled albums apart", () => {
    const one = release(1, { artist: "Can", title: "Can" });
    const other = release(2, { artist: "Can", title: "Can" });
    assert.isFalse(knownAlbums(listener({ votes: [judged("like", one)] })).has(other));
  });
});

const noteFor = (liked: Release, next: Release) => {
  const votes = listener({ votes: [judged("like", liked)] });
  return writeNote(next, foundBy(), votes, judgementOf(votes)).note;
};

describe("notes", () => {
  it("names a shared player with the credit that proves it, and what it relies on", () => {
    const liked = release(1, { title: "Seed", credits: [player(7, "Ada Example")] });
    const next = release(2, { credits: [player(7, "Ada Example", "Percussion")], styles: ["Folk"] });
    const votes = listener({ votes: [judged("like", liked)] });
    const note = writeNote(next, foundBy(), votes, judgementOf(votes));
    assert.include(note.note, "Ada Example");
    assert.include(note.note, "Seed");
    assert.isTrue(note.evidence.some((fact) => fact.includes("Here, Ada Example: Percussion")));
    assert.deepStrictEqual(note.seeds, [albumKeyOf(liked.source)]);
  });

  it("does not credit an engineer as a player, or claim a link that is not there", () => {
    const engineer = player(7, "Ada Example", "Recorded By");
    const votes = listener({ votes: [judged("like", release(1, { credits: [engineer], title: "Seed" }))] });
    const other = release(2, { credits: [engineer], styles: ["Folk"], country: "France" });
    const note = writeNote(other, foundBy(), votes, judgementOf(votes));
    assert.notInclude(note.note, "Ada Example");
    assert.notInclude(note.note, "Seed");
    assert.deepStrictEqual(note.seeds, []);
  });

  it("says when a find does not match the direction outright", () => {
    const asked = listener({ direction: direct("Italian soundtracks") });
    const searched = foundBy({ lane: "asked", direction: "Italian soundtracks" });
    const judgement = judgementOf(asked);
    const italian = release(1, {
      country: "Italy",
      styles: ["Funk", "Jazz-Funk", "Jazz-Rock", "Soundtrack"],
    });
    // The style that was asked for is named even when Discogs lists it last.
    assert.include(
      writeNote(italian, searched, asked, judgement).note,
      "Soundtrack released in Italy, as you asked. A 1978 release, also filed under Funk and Jazz-Funk.",
    );
    const unknown = release(2, { country: null });
    const { note } = writeNote(unknown, searched, asked, judgement);
    assert.include(note, "the catalog does not say that it matches");
    // One that is known to be from elsewhere is not passed off as an answer, whatever found it.
    const elsewhere = release(3, { country: "Brazil" });
    const said = writeNote(elsewhere, searched, asked, judgement);
    assert.include(said.note, "the catalog does not say that it matches");
    assert.notInclude(said.evidence.join(), "no longer ask");
  });

  it("puts what is special first and the answer to a direction after it, without repeating the request", () => {
    const seed = release(1, { title: "Seed", styles: ["Dub"], credits: [player(7, "Ada Example")] });
    const dub = release(2, { styles: ["Dub"], country: "Jamaica", credits: [player(7, "Ada Example")] });
    const noteAfter = (votesLeft: number) => {
      const asked = listener({
        votes: [judged("like", seed)],
        direction: { ...direct("Jamaican dub"), scope: "crate", votesLeft },
      });
      return writeNote(dub, foundBy({ lane: "start" }), asked, judgementOf(asked));
    };
    const later = noteAfter(CRATE_VOTES);
    assert.strictEqual(later.note, noteAfter(CRATE_VOTES - 2).note);
    assert.notInclude(later.note, "Jamaican dub");
    assert.strictEqual(later.lane, "asked");
    assert.match(
      later.note,
      /^Ada Example \(drums\) is on Seed, .* It is Dub released in Jamaica, as you asked\./,
    );
    assert.include(later.evidence, "Your direction: Jamaican dub");
    // Following someone on it is one more thing the listener asked for.
    const both = listener({
      stances: [{ thread: { id: "player:7", kind: "player", name: "Ada Example" }, stance: "more" }],
      direction: direct("Jamaican dub"),
    });
    assert.strictEqual(
      writeNote(dub, foundBy(), both, judgementOf(both)).note,
      "You follow Ada Example. Here Ada Example is credited with drums, on a record by Artist 2. It is Dub released in Jamaica, as you asked.",
    );
  });

  it("follows a sideman to their own record, and a leader to someone else's", () => {
    const ada = { artistId: 7, name: "Ada Example" };
    const hers = release(1, { artist: "Ada Example", title: "Solo", leaders: [ada], styles: ["Folk"] });
    const guest = release(2, { title: "Guest", credits: [player(7, "Ada Example")] });
    assert.include(
      noteFor(guest, hers),
      "Ada Example (drums) is on Guest, which you liked. This one has Ada Example’s name on the cover.",
    );
    assert.include(
      noteFor(hers, guest),
      "Ada Example made Solo, which you liked. Here Ada Example is credited",
    );
  });

  it("does not take a missing label for a connection", () => {
    for (const label of ["Not On Label", "Not On Label (Ada Self-released)", "none"]) {
      const votes = listener({ votes: [judged("like", release(1, { label, styles: ["Folk"] }))] });
      const { evidence } = writeNote(release(2, { label }), foundBy(), votes, judgementOf(votes));
      assert.isFalse(evidence.some((fact) => fact.startsWith("Same label")));
    }
  });
});

describe("threads", () => {
  it("counts albums, and shows a player once two of them agree", () => {
    const votes = [1, 2].map((id) =>
      judged("like", release(id, { credits: [player(7, "Ada Example")] }), id),
    );
    const ada = (count: number) =>
      threadsFor(listener({ votes: votes.slice(0, count) })).find(({ thread }) => thread.id === "player:7");
    assert.isUndefined(ada(1));
    assert.deepInclude(ada(2), { liked: 2, stance: "auto", albums: ["Album 1", "Album 2"] });
  });

  it("do not take the catalog's words for no label as a label, in a collection either", () => {
    const owned = ["none", "None", "Not On Label"].map((label, id) => ({
      releaseId: id,
      artist: `Artist ${id}`,
      title: `Title ${id}`,
      label,
    }));
    assert.deepStrictEqual(threadsFor(listener({ owned })), []);
  });
});

describe("the threads of one record", () => {
  it("start with those that run through other likes, with their titles", () => {
    const votes = [
      judged("like", release(2, { title: "Newer", credits: [player(7, "Ada Example")] }), 2),
      judged("like", release(1, { title: "Older", credits: [player(7, "Ada Example")] }), 1),
    ];
    const next = release(3, {
      label: "Not On Label",
      styles: ["Folk"],
      credits: [player(8, "Bo Example", "Bass"), player(7, "Ada Example", "Percussion")],
    });
    const told = listener({ votes });
    const [first, ...others] = trailsOf(next, told, judgementOf(told));
    assert.deepInclude(first, { role: "percussion", liked: ["Newer", "Older"], stance: "auto" });
    assert.isFalse(others.some(({ thread }) => thread.kind === "label"));
  });
});

describe("a collection export", () => {
  it("reads quoted rows and keeps only what identifies the record", () => {
    const csv = [
      "\uFEFFCatalog#,Artist,Title,Label,Released,release_id,CollectionFolder,Collection Notes",
      'EX-1,"Null Island (2)","Zero, ""Live""","Example (3), Other",1979,12,Private,"secret\nnote"',
      "EX-2,,Nameless,Example,1980,13,Private,",
    ].join("\r\n");
    assert.deepStrictEqual(readCollection(csv), {
      owned: [{ releaseId: 12, artist: "Null Island", title: 'Zero, "Live"', label: "Example" }],
      skippedRows: 1,
    });
  });

  it("refuses an export without one usable record, so it cannot replace a good one", () => {
    assert.isUndefined(readCollection("release_id,Artist,Title\n,Someone,Something"));
  });

  it("refuses broken quoting, which would put notes into a title", () => {
    const header = "release_id,Artist,Title,Label,Notes\n";
    assert.isUndefined(readCollection(`${header}1,Someone,"Open,Kite,private\n2,Other,Two,Kite,`));
    assert.isUndefined(readCollection(`${header}1,Someone,"Open,Kite,private\n2,Other,"Two",Kite,`));
    // Two damaged rows can close each other's quotes and still have the right number of columns.
    assert.isUndefined(
      readCollection(`${header}1,Someone,"Open,Kite,private\n2,Other,Live 7",Kite,\n3,Third,Three,Kite,`),
    );
    for (const end of ["\r", "\r\n", "\v", "\u0085", "\u2028"]) {
      assert.isUndefined(
        readCollection(
          `${header}1,Someone,"Open,Kite,private${end}2,Other,Live 7",Kite,\n3,Third,Three,Kite,`,
        ),
      );
    }
    // A program that ends lines with only a carriage return is still understood.
    assert.strictEqual(
      readCollection("release_id,Artist,Title\r1,Someone,One\r2,Other,Two")?.owned.length,
      2,
    );
    const note = readCollection(`${header}1,Someone,One,Kite,"two\nlines"`);
    assert.strictEqual(note?.owned.length, 1);
    // An inch mark inside a value is no quoting, and a row of another length is skipped.
    const read = readCollection(`${header}1,Someone,Live 7" Take,Kite,\n2,Other,Two`);
    assert.deepStrictEqual(
      read?.owned.map(({ title }) => title),
      ['Live 7" Take'],
    );
    assert.strictEqual(read?.skippedRows, 1);
  });

  it("refuses a file that is something else", () => {
    assert.isUndefined(readCollection("name,age\nAda,36"));
  });
});

const matchOf = (text: string, record: Release, origin: Partial<Found> = {}) => {
  const { release: found, origin: how } = sleeve(record, origin);
  return judgementOf(listener({ direction: direct(text) })).matchOf(found, how);
};

describe("a mood", () => {
  const spiritual = "warm spiritual jazz, late at night";
  it("is read apart from the styles, genres and years next to it", () => {
    assert.deepInclude(readDirection(spiritual), {
      styles: ["Spiritual Jazz"],
      genres: [],
      moods: ["warm", "late at night"],
    });
    assert.deepInclude(readDirection("mellow jazz from the 60s"), {
      styles: [],
      genres: ["Jazz"],
      moods: ["mellow"],
      years: { from: 1960, to: 1969 },
    });
    assert.deepInclude(readDirection("dreamy"), { styles: [], genres: [], moods: ["dreamy"] });
    assert.deepInclude(readDirection("Japanese fusion"), { styles: ["Fusion"], moods: [] });
  });

  it("is never among the facts, and says so when nothing speaks for it", () => {
    const plain = matchOf(spiritual, release(1, { styles: ["Spiritual Jazz"] }));
    assert.deepStrictEqual(plain, {
      facts: ["Spiritual Jazz"],
      found: null,
      mood: { hints: [], unknown: ["warm", "late at night"] },
      byMeaning: false,
    });
    const named = matchOf(spiritual, release(2, { title: "Night Ferry", styles: ["Spiritual Jazz"] }));
    assert.deepStrictEqual(named?.facts, ["Spiritual Jazz"]);
    // A word in the title is only a word. It is told, but the mood is as unknown as before.
    assert.deepStrictEqual(named?.mood, {
      hints: [{ _tag: "Title", word: "Night" }],
      unknown: ["warm", "late at night"],
    });
    assert(named !== undefined);
    assert.isFalse(isMoodGuessed(named));
  });

  it("does not make up for a style that was asked for by name, whatever search found the record", () => {
    const loud = release(1, { title: "Warm Night", styles: ["Free Jazz", "Modal"] });
    assert.isUndefined(matchOf(spiritual, loud));
    const asAnswer = { lane: "asked", direction: spiritual, byMeaning: true, meantFor: spiritual } as const;
    assert.isUndefined(matchOf(spiritual, loud, asAnswer));
    const later = release(2, { styles: ["Spiritual Jazz"], year: 1991 });
    const dated = `${spiritual}, from the 70s`;
    assert.isUndefined(matchOf(dated, later, { ...asAnswer, direction: dated, meantFor: dated }));
  });

  it("lets a missing place pass only when a search compared the other words", () => {
    const text = "dub piano from Japan";
    const unknown = release(1, { styles: ["Dub"], country: null });
    // A search by facts leaves "piano" out, so nothing speaks for that.
    assert.isUndefined(matchOf(text, unknown, { lane: "asked", direction: text }));
    const meant = matchOf(text, unknown, { lane: "asked", direction: text, byMeaning: true });
    assert.deepInclude(meant, { facts: [], found: "close in meaning to “piano”", byMeaning: true });
    const elsewhere = { ...unknown, country: "Brazil" };
    assert.isUndefined(matchOf(text, elsewhere, { lane: "asked", direction: text, byMeaning: true }));
  });

  it("is no part of a request without one, however the record was found", () => {
    const fact = matchOf("dub", release(1, { styles: ["Dub"] }), {
      lane: "asked",
      direction: "dub",
      byMeaning: true,
    });
    assert.deepInclude(fact, { facts: ["Dub"], mood: null, byMeaning: true });
    const loose = matchOf("piano", release(2), { lane: "asked", direction: "piano" });
    assert.deepInclude(loose, { facts: [], mood: null, found: "a search for “piano” found it" });
  });

  it("leads to a note with only the words that were searched for", () => {
    const text = "warm piano, no disco";
    const asked = listener({ direction: direct(text) });
    const [, plain] = planDig(asked, judgementOf(asked));
    assert.isDefined(plain);
    const found = foundBy({ lane: "asked", direction: text, query: describeQuery(plain.query) });
    const { evidence, note } = writeNote(release(1), found, asked, judgementOf(asked));
    assert.include(note, "Discogs lists this for “piano”");
    assert.include(evidence, "Found by looking for: piano");
  });

  it("is not what a search by meaning for the other words compared", () => {
    const text = "warm piano";
    const found = matchOf(text, release(1), { lane: "asked", direction: text, byMeaning: true });
    assert.deepInclude(found, {
      found: "close in meaning to “piano”",
      mood: { hints: [], unknown: ["warm"] },
      byMeaning: true,
    });
    const asWords = foundBy({ lane: "asked", direction: text, byMeaning: true });
    const warm = listener({ direction: direct(text) });
    const { note } = writeNote(release(1), asWords, warm, judgementOf(warm));
    assert.include(note, "near “piano”");
    assert.include(note, "The mood is unknown: the catalog does not say.");
    // One that did compare it is only about what was asked for, not about what to leave out.
    const without = "warm piano, no disco";
    const how = foundBy({ lane: "asked", direction: without, byMeaning: true, meantFor: without });
    const asked = listener({ direction: direct(without) });
    assert.include(writeNote(release(1), how, asked, judgementOf(asked)).note, "near “warm piano”");
  });

  it("names the one style that a search by facts looks for", () => {
    const asked = listener({ direction: direct("warm") });
    const [first] = planDig(asked, judgementOf(asked));
    assert.isAbove(first?.query.styles?.length ?? 0, 1);
    assert.strictEqual(first === undefined ? "" : describeQuery(first.query), first?.query.styles?.[0]);
  });

  it("sorts what a search for the other words found", () => {
    const asked = judgementOf(listener({ direction: direct("warm piano") }));
    const loud = release(1, { styles: ["Hardcore"] });
    const soul = release(2, { styles: ["Soul-Jazz", "Ballad"] });
    assert.isAbove(asked.score(soul), asked.score(loud));
  });

  it("counts a tag or a word once, however many moods it leans towards", () => {
    // One tag for two moods is as little as one tag for one.
    const ballads = release(1, { styles: ["Ballad"] });
    assert.isUndefined(matchOf("warm, late at night", ballads));
    // Two tags for one mood are two things that speak for it.
    const cool = release(2, { styles: ["Cool Jazz", "Ballad"] });
    assert.deepStrictEqual(matchOf("late at night", cool)?.mood, {
      hints: [{ _tag: "Tags", moods: ["late at night"], tags: ["Cool Jazz", "Ballad"] }],
      unknown: [],
    });
    // A word in the title does not turn one tag into two.
    const titled = matchOf("late at night", release(3, { title: "Night Ferry", styles: ["Ballad"] }));
    assert.deepStrictEqual(
      titled?.mood?.hints.map(({ _tag }) => _tag),
      ["Title"],
    );
  });

  it("names a tag for every mood that it claims", () => {
    const both = release(1, { styles: ["Dub", "Soul", "Gospel", "Cool Jazz"] });
    const mood = matchOf("warm, late at night, dub", both)?.mood;
    const [hint] = mood?.hints ?? [];
    assert(hint?._tag === "Tags");
    assert.deepStrictEqual(hint.moods, ["warm", "late at night"]);
    assert.include(hint.tags, "Cool Jazz");
    assert.lengthOf(hint.tags, 2);
  });

  it("puts tags before any number of words in a title, which only break a tie", () => {
    const { score } = judgementOf(listener({ direction: direct("late night dub") }));
    const titled = score(release(1, { title: "Moon Night Dream", styles: ["Dub"] }));
    assert.isAbove(score(release(2, { styles: ["Dub", "Ambient", "Cool Jazz"] })), titled + 1);
    const plain = score(release(3, { styles: ["Dub"] }));
    assert.isAbove(titled, plain);
    assert.closeTo(titled, plain, 0.1);
    // Tags that are not enough by themselves are not enough with a word next to them.
    const mixed = { styles: ["Dub", "Cool Jazz", "Ballad", "Noise"] };
    const named = matchOf("late night dub", release(4, { ...mixed, title: "Night" }));
    assert(named !== undefined);
    assert.isFalse(isMoodGuessed(named));
  });

  it("is known to be found by meaning, whichever search was first", () => {
    const both = matchOf(spiritual, release(1, { styles: ["Spiritual Jazz"] }), {
      lane: "asked",
      direction: spiritual,
      meantFor: spiritual,
    });
    assert.deepInclude(both, {
      facts: ["Spiritual Jazz"],
      byMeaning: true,
      mood: { hints: [{ _tag: "Meaning" }], unknown: [] },
    });
    const other = matchOf(spiritual, release(1, { styles: ["Spiritual Jazz"] }), {
      lane: "asked",
      direction: "an earlier one",
      meantFor: "an earlier one",
    });
    assert.isFalse(other?.byMeaning);
  });

  it("is left out of the words that a catalog without a search by meaning gets", () => {
    const asked = listener({ direction: direct("warm piano") });
    const paths = planDig(asked, judgementOf(asked)).filter(({ isDirection }) => isDirection === true);
    const plain = paths.filter(({ isName }) => isName !== true).map(({ query }) => query.plain ?? query.text);
    assert.isNotEmpty(plain);
    assert.isTrue(plain.every((words) => words === "piano"));
    // No search looked for a style that leans towards warm, so nothing can say that it did.
    assert.isTrue(paths.every(({ query }) => query.styles === undefined));
  });

  it("can be all there is, and then takes more than one tag or a find by meaning", () => {
    const soul = release(1, { styles: ["Soul-Jazz"] });
    assert.isUndefined(matchOf("late at night", soul));
    const asAnswer = { lane: "asked", direction: "late at night", meantFor: "late at night" } as const;
    const meant = matchOf("late at night", soul, asAnswer);
    assert.deepStrictEqual(meant?.facts, []);
    assert.deepStrictEqual(meant?.mood?.hints[0], { _tag: "Meaning" });
  });

  it("puts a guess before what only has the tag, and says once in the note what it goes by", () => {
    const front = sleeve(release(1));
    const plain = sleeve(release(2, { styles: ["Spiritual Jazz"] }));
    const night = sleeve(release(3, { title: "Night Ferry", styles: ["Spiritual Jazz"] }));
    const asAnswer = { lane: "asked", direction: spiritual, byMeaning: true, meantFor: spiritual } as const;
    const near = sleeve(release(4, { title: "Late Night", styles: ["Spiritual Jazz"] }), asAnswer);
    const tagged = sleeve(release(5, { styles: ["Spiritual Jazz", "Soul-Jazz", "Ballad"] }));
    const waiting = [front, plain, night, near, tagged];
    const asked = listener({ waiting, direction: direct(spiritual) });
    const { notes, order } = arrangeCrate(asked, judgementOf(asked));
    assert.sameMembers(order.slice(0, 2), [near.albumKey, tagged.albumKey]);
    const noteOf = ({ albumKey }: Waiting) => notes.find((note) => note.albumKey === albumKey)?.note ?? "";
    assert.include(noteOf(night), "The mood is unknown: “Night” in the title is a hint at most.");
    assert.include(noteOf(plain), "The mood is unknown: the catalog does not say.");
    assert.include(noteOf(near), "The mood is a guess, from how close its catalog entry is to your words.");
    assert.match(noteOf(tagged), /is a guess, from its tags: /);
    // The request is in sight already. The note does not echo the mood back.
    for (const said of [night, plain, near].map(noteOf)) {
      assert.notInclude(said, "late at night");
      assert.strictEqual(said.split("mood").length, 2);
    }
  });

  it("is searched for by meaning and held to the facts, with the facts searched next to it", () => {
    const asked = listener({ direction: direct(spiritual) });
    const paths = planDig(asked, judgementOf(asked)).filter(({ isDirection }) => isDirection === true);
    const [meant, ...others] = paths;
    assert.isTrue(meant?.isMood);
    assert.deepInclude(meant?.query, { styles: ["Spiritual Jazz"], depth: "deep" });
    assert.isTrue(
      others.some(({ query }) => query.depth === "wanted" && query.styles?.[0] === "Spiritual Jazz"),
    );
    // Every search is held to a fact, so none of them is spent on the words alone.
    assert.isTrue(paths.every(({ query }) => query.styles !== undefined));
  });
});

describe("the end of a part in a direction", () => {
  it("keeps two styles apart, and one style together", () => {
    for (const text of ["dub, jazz", "dub,jazz", "dub; jazz"]) {
      assert.deepInclude(readDirection(text), { styles: ["Dub"], genres: ["Jazz"] });
    }
    assert.deepInclude(readDirection("modal jazz"), { styles: ["Modal"], genres: [] });
  });

  it("looks for both of two kinds of music in every dig", () => {
    for (const text of ["dub, jazz", "dub, samba", "deeper cuts dub, jazz"]) {
      for (const digs of [0, 1, 2, 3]) {
        const asked = listener({ direction: direct(text), digs });
        const firsts = planDig(asked, judgementOf(asked))
          .filter(({ isDirection }) => isDirection === true)
          .map(({ query }) => query.styles?.[0] ?? query.genres?.[0]);
        assert.strictEqual(new Set(firsts).size, 2, `${text}, dig ${digs}`);
      }
    }
  });

  it("does not take one word of a title for all of it", () => {
    const text = "Kind of Blue";
    assert.isDefined(matchOf(text, release(1, { title: "Kind of Blue" })));
    assert.isUndefined(matchOf(text, release(2, { title: "Blue Train" })));
  });
});

describe("a crate with too much in it", () => {
  it("lets go of what fits before the few on a followed thread", () => {
    const dubs = Array.from({ length: 28 }, (_, index) => sleeve(release(index + 10, { styles: ["Dub"] })));
    const followed = sleeve(release(2, { styles: ["Fusion"] }));
    const asked = listener({
      waiting: [sleeve(release(1, { styles: ["Folk"] })), ...dubs, followed],
      direction: direct("dub"),
      stances: [{ thread: style("Fusion"), stance: "more" }],
    });
    const { order, remove } = arrangeCrate(asked, judgementOf(asked));
    assert.include(order, followed.albumKey);
    assert.strictEqual(remove.length, 5);
  });
});

describe("a record that is on two followed threads", () => {
  it("stays when it is the only one on the older of them", () => {
    const dubs = Array.from({ length: 28 }, (_, index) => sleeve(release(index + 10, { styles: ["Dub"] })));
    const both = sleeve(release(2, { styles: ["Dub", "Fusion"], artist: "Artist 10" }));
    const asked = listener({
      waiting: [sleeve(release(1, { styles: ["Folk"] })), ...dubs, both],
      stances: [
        { thread: style("Dub"), stance: "more" },
        { thread: style("Fusion"), stance: "more" },
      ],
    });
    assert.include(arrangeCrate(asked, judgementOf(asked)).order, both.albumKey);
  });
});

describe("finds for an earlier direction", () => {
  const fresh = Array.from({ length: 6 }, (_, index) => sleeve(release(index + 10, { styles: ["Dub"] })));
  const stale = sleeve(release(2, { styles: ["Disco"] }), {
    lane: "asked",
    direction: "disco",
    query: "disco",
  });

  it("leave after a dig once enough else waits, and never the record on top", () => {
    const waiting = [sleeve(release(1)), stale, ...fresh];
    const asked = listener({ waiting, direction: direct("dub") });
    const removedBy = (isSettled: boolean, of = asked) =>
      arrangeCrate(of, judgementOf(of), undefined, isSettled).remove;
    assert.deepStrictEqual(removedBy(true), [stale.albumKey]);
    assert.deepStrictEqual(removedBy(false), []);
    assert.deepStrictEqual(removedBy(true, { ...asked, waiting: [stale, ...fresh] }), []);
    assert.deepStrictEqual(removedBy(true, { ...asked, waiting: [sleeve(release(1)), stale] }), []);
  });

  it("stay when a search by meaning came close to them for the new one", () => {
    const text = "warm piano";
    const again = {
      ...stale,
      origin: { ...foundBy({ lane: "asked", direction: "disco" }), score: 0, meantFor: text },
    };
    const asked = listener({ waiting: [sleeve(release(1)), again, ...fresh], direction: direct(text) });
    const { notes, remove } = arrangeCrate(asked, judgementOf(asked), undefined, true);
    assert.deepStrictEqual(remove, []);
    const note = notes.find(({ albumKey }) => albumKey === again.albumKey);
    assert.include(note?.note, "The catalog puts this near “warm piano”");
  });
});

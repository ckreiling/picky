import {
  AlbumKey,
  Crate,
  DirectionScope,
  type DigReport,
  type DigStatus,
  shortName,
  Stance,
  ThreadRef,
  Verdict,
  type Vote,
} from "@picky/contracts";
import { DateTime, Layer, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Collapsible, Swipe } from "effect/ui/kit";

import { CastVote } from "../commands/cast-vote.ts";
import { DigNow } from "../commands/dig-now.ts";
import { Refresh } from "../commands/refresh.ts";
import { SetAside } from "../commands/set-aside.ts";
import { SetThread } from "../commands/set-thread.ts";
import { SteerDig } from "../commands/steer-dig.ts";
import { UndoVote } from "../commands/undo-vote.ts";
import { CrateQuery } from "../queries/crate-query.ts";
import { HistoryQuery } from "../queries/history-query.ts";
import { AppRoute } from "../routes.ts";
import { failureText } from "../services/api.ts";
import { Overlay } from "../ui/overlay.ts";
import { icon } from "../ui/icon.ts";
import { firstSize, spellings } from "../ui/names.ts";
import { RecordShown } from "../ui/record-shown.ts";
import { SwipeSleeve } from "../ui/swipe.ts";
import {
  answer,
  callFor,
  type Change,
  Changed,
  Changes,
  closeTune,
  clearing,
  noChanges,
  openTune,
  refuse,
  Refused,
  said,
  send,
  undoOf,
  UNTIL_SHOWN,
} from "./changes.ts";
import { evidenceList, laneText, notice, pressingOf, stanceNotice, turnedText } from "./facts.ts";
import { discogsLink, listenButton, VideoPanel, WatchButton } from "./listen.ts";
import { cover, vinyl } from "./sleeve.ts";
import { fitText, matchesDialog, moodSource, Wall, wallOf } from "./matches.ts";
import { steeringPanel } from "./steering.ts";
import { holeButtons, rabbitHoles, trailChips } from "./trails.ts";
import { TuneDialog } from "./tune-dialog.ts";

/** The ways a record can leave the stage. Only the first two are a verdict. */
const Exit = Schema.Literals(["like", "pass", "aside"]);
type Exit = typeof Exit.Type;

const CratePageMessage = UiSchema.TaggedEnum({
  RequestedVote: { verdict: Verdict },
  MovedSleeve: { event: Swipe.Event },
  RequestedUndo: {},
  RequestedAside: {},
  /** A finger or a key went down on the buttons of this record. */
  Pressed: { albumKey: Schema.NullOr(AlbumKey) },
  /** Enter is still down. */
  HeldEnter: {},
  /** It came up again on one of them. */
  Released: { on: Schema.Literals(["like", "pass", "aside", "undo"]) },
  RequestedJump: { albumKey: AlbumKey },
  WentBack: {},
  OpenedMatches: {},
  ClosedMatches: {},
  ShowedRecord: {},
  ToggledEvidence: { open: Schema.Boolean },
  ToggledThread: { thread: ThreadRef, stance: Stance },
  OpenedVideo: { albumKey: AlbumKey },
  CameUp: { albumKey: Schema.NullOr(AlbumKey) },
  ClosedVideo: {},
  FoundBroken: { youtubeId: Schema.String },
  ForgotBroken: {},
  PressedEscape: {},
  OpenedTune: {},
  ClosedTune: {},
  ClearedDirection: { shown: Schema.String, from: Schema.Literals(["page", "dialog"]) },
  TookBack: {},
  RequestedDig: {},
  LeftScreen: {},
  Saved: { notice: Schema.String, since: Schema.Int, left: Schema.NullOr(AlbumKey) },
  BroughtBack: { title: Schema.String, verdict: Verdict, since: Schema.Int },
  AskedTune: { text: Schema.String, scope: DirectionScope },
  Changed,
  Refused,
  StartedDig: {},
  DigFailed: { reason: Schema.String },
  CaughtUp: {},
  Failed: { reason: Schema.String, stale: Schema.Boolean },
});

const RecordOnStage = Html.ref("RecordOnStage", "div");
const Stage = Html.ref("Stage", "section");

const verdictText: Record<Verdict, string> = { like: "Liked", pass: "Passed on" };

/** Whether the page has the crate as it is after the last change. An old one that is read again right now is not. */
const isSettled = (result: AsyncResult.AsyncResult<Crate, unknown>) =>
  AsyncResult.isSuccess(result) && !result.waiting;

/** The crate as last seen. A refresh that fails keeps it, so a hiccup does not stop the music. */
const lastCrate = (result: AsyncResult.AsyncResult<Crate, unknown>) =>
  Option.getOrUndefined(AsyncResult.value(result));

const latestVote = (
  result: AsyncResult.AsyncResult<{ readonly recent: ReadonlyArray<Vote> }, unknown>,
): Vote | undefined => (AsyncResult.isSuccess(result) ? result.value.recent[0] : undefined);

const failed = (error: { readonly _tag: string; readonly message: string }) =>
  CratePageMessage.Failed({
    reason: failureText(error),
    stale: error._tag === "SleeveNotCurrent" || error._tag === "SleeveGone" || error._tag === "VoteNotLatest",
  });

/** What the search by meaning brought in, when one is set up. Ends the sentence before it. */
const meaningText = ({ added, meaning }: DigReport) => {
  if (meaning === null) return ".";
  if (meaning.problem !== null) return `. Discogs stood in for the search by meaning. ${meaning.problem}`;
  return added === 0 || meaning.added === 0 ? "." : `, ${meaning.added} of them found by meaning.`;
};

/** The most ticks for what waits. A full crate has fewer. The rest is a number, when many were put back. */
const MOST_AHEAD = 30;

/** How much is left, and how much of it is for each thing that the listener asked for. */
const leftText = ({ ahead, remaining, steering: { answers } }: Crate) => {
  const followed = ahead.filter((kind) => kind === "followed").length;
  return [
    remaining === 0 ? "" : `${remaining} to go`,
    fitText(answers),
    followed === 0 ? "" : `${followed} followed`,
  ]
    .filter((text) => text !== "")
    .join(" · ");
};

/** What a dig is after. Once it has what was asked for, it only fills up the crate and nobody has to wait. */
const diggingText = ({ dig: { progress }, direction, steering }: Crate) => {
  if (progress !== null && !progress.isAnswering) return "Filling up the crate";
  // The panel says how it goes with a direction that has nothing yet.
  const isSaid = direction !== null && direction.reading.search !== "" && steering.answers.length === 0;
  return isSaid && steering.match === null ? "" : "Digging for more";
};

export const CratePageNoDeps = Html.component({
  name: "CratePage",
  model: Schema.Struct({
    /** A record on its way out, with the crate it was in. */
    leaving: Schema.NullOr(
      Schema.Struct({ crate: Crate, exit: Exit, gone: Schema.Boolean, saved: Schema.Boolean }),
    ),
    undoing: Schema.Boolean,
    /** Which side the record on screen came from. Undo brings one back from where it went. */
    entrance: Schema.Literals(["next", "like", "pass"]),
    /** The record whose player is open. Another tab can change the one on top, which must not start to play. */
    watching: Schema.NullOr(AlbumKey),
    /** Videos that turned out not to play here. Opening the player again skips them at once. */
    broken: Schema.Array(Schema.String),
    evidenceOpen: Schema.Boolean,
    /** Whether a record left or came back since the page opened. Then the next one is brought into view. */
    hasMoved: Schema.Boolean,
    changes: Changes,
    /** The record whose buttons are being pressed. Another one can come up before the press ends. */
    pressed: Schema.NullOr(AlbumKey),
    /** Whether the crate on screen is still the one from before the last change. Nothing may act on it then. */
    behind: Schema.Boolean,
    /** The matches as they were when their wall was opened, or `null` when it is closed. */
    matches: Schema.NullOr(Wall),
    problem: Schema.NullOr(Schema.String),
  }),
  message: CratePageMessage,
  queries: {
    crate: { query: CrateQuery, args: () => ({}) },
    history: { query: HistoryQuery, args: () => ({}) },
  },
}).make({
  init: () => ({
    leaving: null,
    undoing: false,
    entrance: "next",
    watching: null,
    broken: [],
    evidenceOpen: false,
    hasMoved: false,
    changes: noChanges,
    pressed: null,
    // It was read for another page, which may have changed something since.
    behind: true,
    matches: null,
    problem: null,
  }),
  update: ($, message) => {
    const { leaving } = $.model;
    const crate = lastCrate($.queries.crate);
    // One decision at a time. Keys, buttons and swipes all wait for it.
    const isBusy = leaving !== null || $.model.undoing || $.model.behind;
    // A change of taste keeps the record on top, so that can still be judged. What it leads to may be gone.
    const leadsNowhere = isBusy || $.model.changes.open > 0 || AsyncResult.isFailure($.queries.crate);
    // The answer to a command comes after its refetch. If that failed or took too long, the page is behind.
    const behind = !isSettled($.queries.crate);
    const since = $.model.changes.sent;

    /** Sends the record on top away and saves why. The page waits for both. */
    const leave = (exit: Exit, next?: AlbumKey, pressed = $.model.pressed) => {
      const sleeve = crate?.sleeve;
      if (isBusy || crate === undefined || sleeve === null || sleeve === undefined) return $.model;
      const { albumKey, release } = sleeve;
      if (next !== undefined && (leadsNowhere || next === albumKey)) return $.model;
      const title = shortName(release.title);
      const step = $.evolve({
        leaving: { crate, exit, gone: false, saved: false },
        pressed,
        watching: null,
        matches: null,
        problem: null,
        changes: said($.model.changes, ""),
      });
      const gone = HtmlCommand.waitForAnimations(RecordOnStage, () => CratePageMessage.LeftScreen());
      if (exit === "aside") {
        // With nothing behind it, the back of the crate is where it already is.
        if (crate.remaining < 2) return $.model;
        return step.run(
          gone,
          SetAside.make(next === undefined ? { albumKey } : { albumKey, next }).pipe(
            Command.match({
              onSuccess: () =>
                CratePageMessage.Saved({
                  notice: `${title} waits at the back of the crate.`,
                  since,
                  left: albumKey,
                }),
              onFailure: failed,
            }),
            Command.afterRefetch(UNTIL_SHOWN),
          ),
        );
      }
      return step.run(
        gone,
        CastVote.make({ albumKey, verdict: exit }).pipe(
          Command.match({
            onSuccess: () =>
              CratePageMessage.Saved({ notice: `${verdictText[exit]} ${title}.`, since, left: null }),
            onFailure: failed,
          }),
          Command.afterRefetch(UNTIL_SHOWN),
        ),
      );
    };

    const change = (change: Change, notice: string | null, from: "page" | "dialog" = "page") => {
      const changes = send($.model.changes, from);
      return $.evolve({ problem: null, changes }).run(
        callFor(changes, change, notice, {
          changed: CratePageMessage.Changed,
          refused: CratePageMessage.Refused,
        }),
      );
    };

    /** The next record comes up once the last one is both saved and out of sight. */
    const depart = (
      { behind = $.model.behind, ...done }: { readonly gone?: true; readonly saved?: true; behind?: boolean },
      changes = $.model.changes,
    ) => {
      if (leaving === null) return $.model;
      const next = { ...leaving, ...done };
      return next.gone && next.saved
        ? $.evolve({ leaving: null, evidenceOpen: false, entrance: "next", hasMoved: true, changes, behind })
        : $.evolve({ leaving: next, changes, behind });
    };

    const closeVideo = () =>
      $.evolve({ watching: null }).run(
        HtmlCommand.focus(WatchButton, () => Component.noop, { preventScroll: true }),
      );

    const undo = (pressed = $.model.pressed) => {
      const last = latestVote($.queries.history);
      if (isBusy || last === undefined) return $.model;
      // The record comes back with the refetch, before the answer does.
      return $.evolve({
        undoing: true,
        pressed,
        hasMoved: true,
        problem: null,
        changes: said($.model.changes, ""),
      }).run(
        UndoVote.make({ voteId: last.voteId }).pipe(
          Command.match({
            onSuccess: () =>
              CratePageMessage.BroughtBack({ title: last.title, verdict: last.verdict, since }),
            onFailure: failed,
          }),
          Command.afterRefetch(UNTIL_SHOWN),
        ),
      );
    };

    return CratePageMessage.match(message, {
      Pressed: ({ albumKey }) => $.evolve({ pressed: albumKey }),
      Released: ({ on }) => {
        const { pressed } = $.model;
        // Nobody decided about a record that came up under the finger.
        const isOther = pressed !== null && pressed !== crate?.sleeve?.albumKey;
        // Each press counts once. One without a beginning, as a screen reader sends it, is not held to an old one.
        if (isBusy || isOther) return $.evolve({ pressed: null });
        return on === "undo" ? undo(null) : leave(on, undefined, null);
      },
      HeldEnter: () => $.model,
      RequestedVote: ({ verdict }) => leave(verdict),
      RequestedAside: () => leave("aside"),
      RequestedJump: ({ albumKey }) => leave("aside", albumKey),
      WentBack: () => {
        const { left } = $.model.changes;
        return left === null ? $.model : leave("aside", left);
      },
      OpenedMatches: () => (crate === undefined ? $.model : $.evolve({ matches: wallOf(crate) })),
      ClosedMatches: () => $.evolve({ matches: null }),
      ShowedRecord: () =>
        $.run(
          HtmlCommand.scrollIntoView(Stage, () => Component.noop, { behavior: "smooth", block: "start" }),
        ),
      MovedSleeve: ({ event }) =>
        event._tag === "Dismissed" ? leave(event.direction === "right" ? "like" : "pass") : $.model,
      RequestedUndo: () => undo(),
      ToggledEvidence: ({ open }) => $.evolve({ evidenceOpen: open }),
      ToggledThread: ({ stance, thread }) =>
        change({ _tag: "Thread", thread, stance }, stanceNotice(thread, stance)),
      OpenedVideo: ({ albumKey }) => (leaving === null ? $.evolve({ watching: albumKey }) : $.model),
      // Coming back to a record later must not start its player again.
      CameUp: ({ albumKey }) =>
        $.model.watching === null || $.model.watching === albumKey ? $.model : $.evolve({ watching: null }),
      ClosedVideo: closeVideo,
      FoundBroken: ({ youtubeId }) => $.evolve({ broken: [...$.model.broken, youtubeId] }),
      ForgotBroken: () => $.evolve({ broken: [] }),
      PressedEscape: () => ($.model.watching === null ? $.model : closeVideo()),
      OpenedTune: () => $.evolve({ changes: openTune($.model.changes) }),
      ClosedTune: () => $.evolve({ changes: closeTune($.model.changes) }),
      AskedTune: (to) => change({ _tag: "Direction", to }, turnedText(to.text), "dialog"),
      // A judged record stays up with the crate it was in, so the newest crate can have another direction.
      ClearedDirection: ({ from, shown }) => change(clearing(shown), turnedText(null), from),
      TookBack: () => {
        const { before } = $.model.changes;
        return before === null || $.model.behind ? $.model : change(undoOf(before), null);
      },
      RequestedDig: () =>
        $.evolve({ problem: null }).run(
          DigNow.make({ force: true, wait: false }).pipe(
            Command.match({
              onSuccess: () => CratePageMessage.StartedDig(),
              onFailure: (error) => CratePageMessage.DigFailed({ reason: failureText(error) }),
            }),
          ),
        ),
      StartedDig: () => $.model,
      DigFailed: ({ reason }) => $.evolve({ problem: reason }),
      CaughtUp: () => $.evolve({ behind: false }),
      LeftScreen: () => depart({ gone: true }),
      Saved: ({ left, notice, since }) =>
        depart({ saved: true, behind }, said($.model.changes, notice, since, left)),
      BroughtBack: ({ since, title, verdict }) =>
        $.evolve({
          undoing: false,
          behind,
          watching: null,
          evidenceOpen: false,
          entrance: verdict,
          changes: said($.model.changes, `${shortName(title)} is back.`, since),
        }),
      Changed: (done) => $.evolve({ behind, changes: answer($.model.changes, done) }),
      // It may have been made all the same, so the page has to look again first.
      Refused: (refusal) => $.evolve({ behind: true, ...refuse($.model.changes, refusal) }),
      Failed: ({ reason, stale }) => {
        const next = $.evolve({
          leaving: null,
          undoing: false,
          // It may have been saved all the same, so the page has to look again first.
          behind: true,
          problem: reason,
        });
        return stale ? next.run(Refresh.make({}).pipe(Command.asNoop)) : next;
      },
    });
  },
  view: (h, model) => {
    const loaded = lastCrate(h.queries.crate);
    const recent = Option.getOrUndefined(AsyncResult.value(h.queries.history))?.recent;
    const canUndo = latestVote(h.queries.history) !== undefined;
    const isDown = AsyncResult.isFailure(h.queries.crate);
    // What is on screen may be from before the last change, so nothing may lead on from it.
    const isTurning = model.changes.open > 0 || model.behind;
    const isBusy = model.leaving !== null || model.undoing || isTurning || isDown;

    const undo = h.button
      .class("round")
      .attrs({ type: "button", "aria-label": "Undo the last vote", title: "Undo the last vote" })
      .disabled(!canUndo)
      .on("click", CratePageMessage.Released({ on: "undo" }))
      .children(icon(h, "undo"));

    const digButton = (dig: DigStatus) =>
      h.button
        .class("link")
        .attr("type", "button")
        .disabled(dig.digging || h.isRunning(DigNow))
        .on("click", CratePageMessage.RequestedDig())
        .children("Dig now");

    /** What the search for records is doing, including when it cannot. */
    const digLine = ({ dig, mode }: Crate) => {
      const { digging, last, nextTryAt, progress } = dig;
      if (digging) {
        const sofar =
          progress === null || progress.looked === 0
            ? ""
            : ` ${progress.looked} records looked at, ${progress.checked} looked up, ${progress.added} added so far.`;
        return h.p.class("dig-line busy").children(h.i(), `Digging through the catalog…${sofar}`);
      }
      const retry =
        nextTryAt === null
          ? ""
          : ` Picky tries again at ${DateTime.formatLocal(nextTryAt, { timeStyle: "short" })}.`;
      return h.p
        .class("dig-line")
        .children(
          last === null
            ? "No dig yet."
            : last.problem === null
              ? `Last dig looked at ${last.looked} records and added ${last.added}${meaningText(last)}${mode === "live" ? retry : ""}`
              : `${last.problem}${retry}`,
          digButton(dig),
          h.span(
            mode === "fixture"
              ? "Fixture mode: every record here is invented."
              : "Real releases from Discogs. Videos are links from its community.",
          ),
        );
    };

    /**
     * One tick for each record: the latest verdicts, the one on top and all that
     * wait. So it grows when a dig adds some, and shows where the ones asked for are.
     */
    const meter = ({ ahead, sleeve }: Crate) =>
      h.div
        .class("meter")
        .attr("aria-hidden", "true")
        .children(
          (recent ?? []).toReversed().map(({ verdict, voteId }) => h.i.key(`vote-${voteId}`).class(verdict)),
          sleeve !== null && h.i.key("now").class("now"),
          ahead.slice(0, MOST_AHEAD).map((kind, position) => h.i.key(`ahead-${position}`).class(kind)),
          ahead.length > MOST_AHEAD && h.span.key("more").children(`+${ahead.length - MOST_AHEAD}`),
        );

    const top = (crate: Crate) =>
      h.div.class("top").children(
        h.h1("Today’s crate"),
        h.button
          .class(`outlined ${crate.direction === null ? "" : "tuned"}`)
          .attr("type", "button")
          .on("click", CratePageMessage.OpenedTune())
          .children(icon(h, "tune"), h.span("Tune the dig")),
      );

    /** How far along the crate is and what just happened. It has its own line, so it never covers anything. */
    const news = (crate: Crate) =>
      h.div.class("news").children(
        h.span.class("mono").children(leftText(crate)),
        crate.dig.digging &&
          crate.sleeve !== null &&
          diggingText(crate) !== "" &&
          h.span.key("digging").class("digging").children(h.i(), diggingText(crate)),
        // It is only true once the page shows it.
        notice(h, model.behind ? "" : model.changes.notice),
        model.changes.before !== null &&
          h.button
            .key("back")
            .class("link")
            .attrs({ type: "button", "aria-label": "Undo that change" })
            .disabled(isTurning)
            .on("click", CratePageMessage.TookBack())
            .children("Undo"),
        model.changes.left !== null &&
          // Another tab can have brought it back already.
          model.changes.left !== crate.sleeve?.albumKey &&
          h.button
            .key(`left-${model.changes.left}`)
            .class("link")
            .attr("type", "button")
            .disabled(isBusy)
            .on("click", CratePageMessage.WentBack())
            .children("Go back to it"),
      );

    const stage = (crate: Crate, current: NonNullable<Crate["sleeve"]>) => {
      const { release } = current;
      const leaving = model.leaving?.exit;
      const playing = model.watching === current.albumKey;
      const isBusy = leaving !== undefined || model.undoing || model.behind;
      const styles = crate.trails.filter(({ thread }) => thread.kind === "style").slice(0, 4);
      const holes = rabbitHoles(crate.trails);
      const others = crate.trails
        .filter((trail) => trail.thread.kind !== "style" && !holes.includes(trail))
        .slice(0, 8);
      const onToggle = (thread: ThreadRef, stance: Stance) =>
        CratePageMessage.ToggledThread({ thread, stance });
      const guess = crate.steering.match === null ? "" : moodSource(crate.steering.match);
      return h.section
        .key("stage")
        .ref(Stage)
        .class("stage")
        .attr("aria-label", "The record on top")
        .children(
          // On a phone the dock stays at the bottom, on a desktop it stays under the sleeve.
          h.div.class("deck").children(
            h.div.class(playing ? "artboard artboard-video" : "artboard").children(
              playing
                ? VideoPanel(h, {
                    key: current.albumKey,
                    props: { release, broken: model.broken },
                    onEmit: {
                      Closed: () => CratePageMessage.ClosedVideo(),
                      Failed: ({ youtubeId }) => CratePageMessage.FoundBroken({ youtubeId }),
                      Forgot: () => CratePageMessage.ForgotBroken(),
                    },
                  })
                : h.div
                    .key(current.albumKey)
                    .ref(RecordOnStage)
                    .class(`record from-${model.entrance}`)
                    .attr("data-leaving", leaving)
                    .onMount(
                      SwipeSleeve({
                        directions: isBusy ? [] : ["left", "right"],
                        distance: 70,
                        velocity: 0.5,
                      }).pipe(Mount.map((event) => CratePageMessage.MovedSleeve({ event }))),
                    )
                    .children(
                      vinyl(h),
                      h.div
                        .class("sleeve")
                        .children(
                          cover(h, release),
                          h.strong.class("stamp stamp-like").attr("aria-hidden", "true").children("LIKE"),
                          h.strong.class("stamp stamp-pass").attr("aria-hidden", "true").children("PASS"),
                        ),
                    ),
            ),
            h.div
              .class("dock")
              .onMount(Overlay({}).pipe(Mount.map(() => Component.noop)))
              .children(
                h.div.class("dock-top").children(
                  // The buttons are in reach from anywhere on the page, so they say which record they are for.
                  h.button
                    .class("dock-record")
                    .attrs({
                      type: "button",
                      "aria-label": `Show ${shortName(release.title)}, the record on top`,
                    })
                    .on("click", CratePageMessage.ShowedRecord())
                    .children(
                      h.span.class("thumb").attr("aria-hidden", "true").children(cover(h, release)),
                      h.span
                        .class("dock-names")
                        .children(
                          h.strong.attr("dir", "auto").children(shortName(release.title)),
                          h.span.attr("dir", "auto").children(shortName(release.artist)),
                        ),
                    ),
                  listenButton(h, {
                    release,
                    playing,
                    onOpen: CratePageMessage.OpenedVideo({ albumKey: current.albumKey }),
                    onClose: CratePageMessage.ClosedVideo(),
                  }),
                ),
                h.div
                  .class("actions")
                  .attrs({ role: "group", "aria-label": `Your verdict on ${shortName(release.title)}` })
                  .on("pointerdown", CratePageMessage.Pressed({ albumKey: current.albumKey }))
                  .on("pointercancel", CratePageMessage.Pressed({ albumKey: null }))
                  // Only these two press a button. The shortcuts act by themselves.
                  .on("keydown", ({ key, repeat }) =>
                    !repeat && (key === "Enter" || key === " ")
                      ? CratePageMessage.Pressed({ albumKey: current.albumKey })
                      : undefined,
                  )
                  .children(
                    undo,
                    h.button
                      .class("round")
                      .attrs({
                        type: "button",
                        "aria-label": "Not now",
                        title: "Not now: put it at the back of the crate",
                      })
                      .disabled(crate.remaining < 2)
                      .on("click", CratePageMessage.Released({ on: "aside" }))
                      .children(icon(h, "later")),
                    h.button
                      .class("verdict pass")
                      .attr("type", "button")
                      .on("click", CratePageMessage.Released({ on: "pass" }))
                      .children(icon(h, "pass"), "Pass"),
                    h.button
                      .class("verdict like")
                      .attr("type", "button")
                      .on("click", CratePageMessage.Released({ on: "like" }))
                      .children(icon(h, "like"), "Like"),
                  ),
              ),
          ),
          h.div
            .class("details")
            .key(current.albumKey)
            .onMount(
              RecordShown({ albumKey: current.albumKey, hasMoved: model.hasMoved }).pipe(
                Mount.map(({ albumKey }) => CratePageMessage.CameUp({ albumKey })),
              ),
            )
            .children(
              h.p.class("mono spec").children(pressingOf(release)),
              h.h2.class(firstSize(release.title)).children(spellings(h, release.title)),
              h.p.class(`artist ${firstSize(release.artist)}`).children(spellings(h, release.artist)),
              h.div
                .class("chips")
                .attrs({ role: "group", "aria-label": "Ask for more of a style" })
                .children(trailChips(h, styles, onToggle)),
              h.div.class("note").children(
                h.img.attrs({ src: "/mark.svg", alt: "" }),
                h.div(
                  h.p.class("mono").children(`Picky’s note · ${laneText[current.lane]}`),
                  h.p.class("note-text").children(current.note),
                  Collapsible(h, {
                    key: "evidence",
                    props: { open: model.evidenceOpen },
                    onEmit: {
                      Toggled: ({ open }) => CratePageMessage.ToggledEvidence({ open }),
                      Settled: () => undefined,
                    },
                    view: (parts) =>
                      parts.root(h.div.class("evidence")).children(
                        parts.trigger(h.button.class("link")).children("Why this record"),
                        discogsLink(h, release),
                        parts.panel(h.div.class("evidence-panel"))?.children(
                          evidenceList(h, current),
                          guess !== "" && [
                            h.p.key("guess").class("mono").children("Picky’s guess"),
                            h.p.key("guess-why").class("guess-why").children(guess),
                          ],
                          others.length > 0 && [
                            h.p.key("follow").class("mono").children("Other threads"),
                            h.div
                              .key("others")
                              .class("chips")
                              .children(trailChips(h, others, onToggle)),
                          ],
                        ),
                      ),
                  }),
                ),
              ),
              holes.length > 0 &&
                h.section
                  .key("holes")
                  .class("holes")
                  .attr("aria-label", "Rabbit holes")
                  .children(
                    h.h3.class("mono").children("Rabbit holes"),
                    h.ul.children(holeButtons(h, holes, onToggle)),
                  ),
            ),
        );
    };

    /** No record on top: the first dig is still running, the last one failed, or everything is judged. */
    const nothingLeft = (crate: Crate) => {
      const { dig, mode, total } = crate;
      const title = dig.digging
        ? "Digging…"
        : dig.last !== null && dig.last.problem !== null
          ? "The dig came back empty."
          : total === 0
            ? "The crate is empty."
            : "That’s the crate.";
      const text = dig.digging
        ? "Picky is going through the catalog. The first records are seconds away."
        : total > 0
          ? `You went through all ${total} records.`
          : mode === "live"
            ? "Dig to fill it."
            : "Restart the service to stock it.";
      return h.section
        .key("empty")
        .class(`empty ${dig.digging ? "busy" : ""}`)
        .onMount(
          RecordShown({ albumKey: null, hasMoved: false }).pipe(
            Mount.map(({ albumKey }) => CratePageMessage.CameUp({ albumKey })),
          ),
        )
        .children(
          h.div.class("spinner").children(vinyl(h)),
          h.h2(title),
          h.p(text),
          h.div
            .class("empty-actions")
            .children(
              total > 0 &&
                h.a.class("outlined").attr("href", AppRoute.Likes.href()).children("See your likes"),
              canUndo &&
                h.button
                  .class("outlined")
                  .attr("type", "button")
                  .on("click", CratePageMessage.RequestedUndo())
                  .children("Undo the last vote"),
            ),
        );
    };

    // What comes and goes has a key, so that a video plays on when something appears above it.
    const page = (crate: Crate) => [
      top(crate),
      meter(crate),
      news(crate),
      steeringPanel(h, crate, {
        isBusy,
        onClear: (shown) => CratePageMessage.ClearedDirection({ shown, from: "page" }),
        onBrowse: CratePageMessage.OpenedMatches(),
        onJump: ({ albumKey }) => CratePageMessage.RequestedJump({ albumKey }),
        onDig: CratePageMessage.RequestedDig(),
        onUnfollow: (thread) => CratePageMessage.ToggledThread({ thread, stance: "auto" }),
      }),
      crate.sleeve === null ? nothingLeft(crate) : stage(crate, crate.sleeve),
      crate.sleeve !== null &&
        h.div
          .key("hint")
          .class("hint")
          .attr("aria-hidden", "true")
          .children(h.span("←  Pass"), h.span("Drag the sleeve or use the arrow keys"), h.span("Like  →")),
      crate.next !== null &&
        crate.next.coverUrl !== null &&
        h.img
          .key("preload")
          .class("preload")
          .attrs({ src: crate.next.coverUrl, alt: "", "aria-hidden": "true", referrerpolicy: "no-referrer" }),
      digLine(crate),
      matchesDialog(h, crate, {
        wall: model.matches,
        isBusy,
        onClose: CratePageMessage.ClosedMatches(),
        onShowAll: CratePageMessage.OpenedMatches(),
        onJump: ({ albumKey }) => CratePageMessage.RequestedJump({ albumKey }),
      }),
      TuneDialog(h, {
        key: `tune-${model.changes.opened}`,
        props: {
          open: model.changes.tuning,
          direction: crate.direction,
          busy: model.changes.submitted !== null,
          problem: model.changes.refusal,
        },
        onEmit: {
          Closed: () => CratePageMessage.ClosedTune(),
          Asked: ({ scope, text }) => CratePageMessage.AskedTune({ text, scope }),
          Cleared: ({ shown }) => CratePageMessage.ClearedDirection({ shown, from: "dialog" }),
        },
      }),
    ];

    // The judged record stays up until it has left, whatever the crate says by then.
    const shown = model.leaving?.crate ?? loaded;
    // With the service gone nothing else works either, so that is the one thing to say.
    const problems = isDown
      ? ["Picky’s service did not answer. Check that it is running. This page keeps trying."]
      : [
          model.problem,
          AsyncResult.isFailure(h.queries.history) &&
            "Your votes could not be loaded, so Undo is off for now.",
        ].filter((text) => typeof text === "string");
    return h.div.class("crate").children(
      problems.map((text) => h.p.key(text).class("problem").attr("role", "alert").children(text)),
      shown === undefined ? !isDown && h.p.class("loading").children("Opening the crate…") : page(shown),
    );
  },
  subscriptions: ({ model, queries }) => [
    // The crate that a change led to can come after its answer, when a read failed first or was slow.
    model.behind &&
      isSettled(queries.crate) &&
      Subscription.make("CaughtUp", Stream.succeed(CratePageMessage.CaughtUp())),
    // A browser presses a button again and again while Enter is down, and here the next press is about another record.
    HtmlSubscription.onDocument(
      "keydown",
      ({ key, repeat }) => (repeat && key === "Enter" ? CratePageMessage.HeldEnter() : undefined),
      { preventDefault: true, capture: true },
    ),
    HtmlSubscription.keySequences([
      { key: "ArrowLeft", message: CratePageMessage.RequestedVote({ verdict: "pass" }) },
      { key: "ArrowRight", message: CratePageMessage.RequestedVote({ verdict: "like" }) },
      { key: "n", message: CratePageMessage.RequestedAside() },
      { key: "u", message: CratePageMessage.RequestedUndo() },
      { key: "z", message: CratePageMessage.RequestedUndo() },
      { key: "Escape", whileTyping: true, message: CratePageMessage.PressedEscape() },
    ]),
  ],
});

/** The page with its calls to the service. It still needs the client itself. */
export const CratePage = CratePageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      CrateQuery.layer,
      HistoryQuery.layer,
      CastVote.layer,
      SetAside.layer,
      UndoVote.layer,
      SetThread.layer,
      SteerDig.layer,
      DigNow.layer,
      Refresh.layer,
    ),
  ),
);

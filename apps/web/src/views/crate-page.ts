import {
  AlbumKey,
  Crate,
  type Direction,
  type DigReport,
  type DigStatus,
  shortName,
  Stance,
  ThreadRef,
  Verdict,
  type Vote,
} from "@picky/contracts";
import { DateTime, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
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
import { DockHeight } from "../ui/dock-height.ts";
import { icon } from "../ui/icon.ts";
import { firstSize, spellings } from "../ui/names.ts";
import { RecordShown } from "../ui/record-shown.ts";
import { SwipeSleeve } from "../ui/swipe.ts";
import { Before, steeringTo } from "./before.ts";
import { evidenceList, laneText, pressingOf, stanceNotice, notice } from "./facts.ts";
import { discogsLink, listenButton, VideoPanel, WatchButton } from "./listen.ts";
import { cover, vinyl } from "./sleeve.ts";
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
  ToggledEvidence: { open: Schema.Boolean },
  ToggledThread: { thread: ThreadRef, stance: Stance, was: Stance },
  OpenedVideo: { albumKey: AlbumKey },
  CameUp: { albumKey: Schema.NullOr(AlbumKey) },
  ClosedVideo: {},
  FoundBroken: { youtubeId: Schema.String },
  ForgotBroken: {},
  PressedEscape: {},
  OpenedTune: {},
  ClosedTune: {},
  ClearedDirection: {},
  TookBack: {},
  RequestedDig: {},
  LeftScreen: {},
  Saved: { notice: Schema.String },
  BroughtBack: { title: Schema.String, verdict: Verdict },
  Steered: { notice: Schema.String, before: Schema.NullOr(Before) },
  StartedDig: {},
  Failed: { reason: Schema.String, stale: Schema.Boolean },
});

const RecordOnStage = Html.ref("RecordOnStage", "div");

const verdictText: Record<Verdict, string> = { like: "Liked", pass: "Passed on" };

/** The crate as last seen. A refresh that fails keeps it, so a hiccup does not stop the music. */
const lastCrate = (result: AsyncResult.AsyncResult<Crate, unknown>) =>
  Option.getOrUndefined(AsyncResult.value(result));

const latestVote = (
  result: AsyncResult.AsyncResult<{ readonly recent: ReadonlyArray<Vote> }, unknown>,
): Vote | undefined => (AsyncResult.isSuccess(result) ? result.value.recent[0] : undefined);

const failed = (error: { readonly _tag: string; readonly message: string }) =>
  CratePageMessage.Failed({
    reason: failureText(error),
    stale: error._tag === "SleeveNotCurrent" || error._tag === "VoteNotLatest",
  });

/** What the search by meaning brought in, when one is set up. Ends the sentence before it. */
const meaningText = ({ added, meaning }: DigReport) => {
  if (meaning === null) return ".";
  if (meaning.problem !== null) return `. Discogs stood in for the search by meaning. ${meaning.problem}`;
  return added === 0 || meaning.added === 0 ? "." : `, ${meaning.added} of them found by meaning.`;
};

/** The most ticks for what waits. A full crate has fewer. The rest is a number, when many were put back. */
const MOST_AHEAD = 30;

/** How much is left, and how much of it is what the listener asked for. */
const leftText = ({ ahead, remaining }: Crate) => {
  if (remaining === 0) return "";
  const asked = ahead.filter((kind) => kind === "asked").length;
  return `${remaining} to go${asked === 0 ? "" : ` · ${asked} you asked for`}`;
};

export const CratePageNoDeps = Html.component({
  name: "CratePage",
  model: Schema.Struct({
    /** A record on its way out, with the crate it was in. */
    leaving: Schema.NullOr(
      Schema.Struct({ crate: Crate, exit: Exit, gone: Schema.Boolean, saved: Schema.Boolean }),
    ),
    undoing: Schema.Boolean,
    /**
     * Whether a change of direction or thread is on its way. The next one waits until the
     * page shows it, or Undo would go back to what was there before both.
     */
    changing: Schema.Boolean,
    /** Which side the record on screen came from. Undo brings one back from where it went. */
    entrance: Schema.Literals(["next", "like", "pass"]),
    /** The record whose player is open. Another tab can change the one on top, which must not start to play. */
    watching: Schema.NullOr(AlbumKey),
    /** Videos that turned out not to play here. Opening the player again skips them at once. */
    broken: Schema.Array(Schema.String),
    evidenceOpen: Schema.Boolean,
    tuning: Schema.Boolean,
    notice: Schema.String,
    /** What the last change of direction or thread replaced, until the next record. */
    before: Schema.NullOr(Before),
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
    changing: false,
    entrance: "next",
    watching: null,
    broken: [],
    evidenceOpen: false,
    tuning: false,
    notice: "",
    before: null,
    problem: null,
  }),
  update: ($, message) => {
    const { leaving } = $.model;
    const crate = lastCrate($.queries.crate);
    // One decision at a time. Keys, buttons and swipes all wait for it.
    const isBusy = leaving !== null || $.model.undoing;

    /** Sends the record on top away and saves why. The page waits for both. */
    const leave = (exit: Exit) => {
      const sleeve = crate?.sleeve;
      if (isBusy || crate === undefined || sleeve === null || sleeve === undefined) return $.model;
      const { albumKey, release } = sleeve;
      const title = shortName(release.title);
      const step = $.evolve({
        leaving: { crate, exit, gone: false, saved: false },
        watching: null,
        problem: null,
        notice: "",
        before: null,
      });
      const gone = HtmlCommand.waitForAnimations(RecordOnStage, () => CratePageMessage.LeftScreen());
      if (exit === "aside") {
        // With nothing behind it, the back of the crate is where it already is.
        if (crate.remaining < 2) return $.model;
        return step.run(
          gone,
          SetAside.make({ albumKey }).pipe(
            Command.match({
              onSuccess: () => CratePageMessage.Saved({ notice: `${title} waits at the back of the crate.` }),
              onFailure: failed,
            }),
            Command.afterRefetch("5 seconds"),
          ),
        );
      }
      return step.run(
        gone,
        CastVote.make({ albumKey, verdict: exit }).pipe(
          Command.match({
            onSuccess: () => CratePageMessage.Saved({ notice: `${verdictText[exit]} ${title}.` }),
            onFailure: failed,
          }),
          Command.afterRefetch("5 seconds"),
        ),
      );
    };

    const setThread = (thread: ThreadRef, stance: Stance, done: { notice: string; before: Before | null }) =>
      $.model.changing
        ? $.model
        : $.evolve({ problem: null, changing: true }).run(
            SetThread.make({ thread, stance }).pipe(
              Command.match({ onSuccess: () => CratePageMessage.Steered(done), onFailure: failed }),
              Command.afterRefetch("5 seconds"),
            ),
          );

    const steer = (direction: Direction | null, done: { notice: string; before: Before | null }) =>
      $.model.changing
        ? $.model
        : $.evolve({ problem: null, changing: true }).run(
            SteerDig.make(steeringTo(direction)).pipe(
              Command.match({ onSuccess: () => CratePageMessage.Steered(done), onFailure: failed }),
              Command.afterRefetch("5 seconds"),
            ),
          );

    /** The next record comes up once the last one is both saved and out of sight. */
    const depart = (done: { readonly gone?: true; readonly saved?: true }, notice = $.model.notice) => {
      if (leaving === null) return $.model;
      const next = { ...leaving, ...done };
      return next.gone && next.saved
        ? $.evolve({ leaving: null, evidenceOpen: false, entrance: "next", notice })
        : $.evolve({ leaving: next, notice });
    };

    const closeVideo = () =>
      $.evolve({ watching: null }).run(
        HtmlCommand.focus(WatchButton, () => Component.noop, { preventScroll: true }),
      );

    return CratePageMessage.match(message, {
      RequestedVote: ({ verdict }) => leave(verdict),
      RequestedAside: () => leave("aside"),
      MovedSleeve: ({ event }) =>
        event._tag === "Dismissed" ? leave(event.direction === "right" ? "like" : "pass") : $.model,
      RequestedUndo: () => {
        const last = latestVote($.queries.history);
        if (isBusy || last === undefined) return $.model;
        return $.evolve({ undoing: true, problem: null, notice: "", before: null }).run(
          UndoVote.make({ voteId: last.voteId }).pipe(
            Command.match({
              onSuccess: () => CratePageMessage.BroughtBack({ title: last.title, verdict: last.verdict }),
              onFailure: failed,
            }),
            Command.afterRefetch("5 seconds"),
          ),
        );
      },
      ToggledEvidence: ({ open }) => $.evolve({ evidenceOpen: open }),
      ToggledThread: ({ stance, thread, was }) =>
        setThread(thread, stance, {
          notice: stanceNotice(thread, stance),
          before: { _tag: "Thread", thread, stance: was },
        }),
      OpenedVideo: ({ albumKey }) => (leaving === null ? $.evolve({ watching: albumKey }) : $.model),
      // Coming back to a record later must not start its player again.
      CameUp: ({ albumKey }) =>
        $.model.watching === null || $.model.watching === albumKey ? $.model : $.evolve({ watching: null }),
      ClosedVideo: closeVideo,
      FoundBroken: ({ youtubeId }) => $.evolve({ broken: [...$.model.broken, youtubeId] }),
      ForgotBroken: () => $.evolve({ broken: [] }),
      PressedEscape: () => ($.model.watching === null ? $.model : closeVideo()),
      OpenedTune: () => $.evolve({ tuning: true }),
      ClosedTune: () => $.evolve({ tuning: false }),
      ClearedDirection: () =>
        steer(null, {
          notice: "Back to a little of everything.",
          before: { _tag: "Direction", direction: crate?.direction ?? null },
        }),
      TookBack: () => {
        const { before } = $.model;
        if (before === null) return $.model;
        const done = { notice: "Back to how it was.", before: null };
        return before._tag === "Direction"
          ? steer(before.direction, done)
          : setThread(before.thread, before.stance, done);
      },
      RequestedDig: () =>
        $.evolve({ problem: null, notice: "", before: null }).run(
          DigNow.make({ force: true, wait: false }).pipe(
            Command.match({ onSuccess: () => CratePageMessage.StartedDig(), onFailure: failed }),
          ),
        ),
      StartedDig: () => $.model,
      LeftScreen: () => depart({ gone: true }),
      Saved: ({ notice }) => depart({ saved: true }, notice),
      BroughtBack: ({ title, verdict }) =>
        $.evolve({
          undoing: false,
          watching: null,
          evidenceOpen: false,
          entrance: verdict,
          notice: `${shortName(title)} is back.`,
        }),
      Steered: ({ before, notice }) => $.evolve({ notice, before, tuning: false, changing: false }),
      Failed: ({ reason, stale }) => {
        const next = $.evolve({
          leaving: null,
          undoing: false,
          changing: false,
          notice: "",
          before: null,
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

    const undo = h.button
      .class("round")
      .attrs({ type: "button", "aria-label": "Undo the last vote", title: "Undo the last vote" })
      .disabled(!canUndo)
      .on("click", CratePageMessage.RequestedUndo())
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
      const { digging, last, nextTryAt } = dig;
      if (digging) return h.p.class("dig-line busy").children(h.i(), "Digging through the catalog…");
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

    const toggle = (was: Stance) => (thread: ThreadRef, stance: Stance) =>
      CratePageMessage.ToggledThread({ thread, stance, was });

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
      h.div
        .class("news")
        .children(
          h.span.class("mono").children(leftText(crate)),
          crate.dig.digging &&
            crate.sleeve !== null &&
            h.span.key("digging").class("digging").children(h.i(), "Digging for more"),
          notice(h, model.notice),
          model.before !== null &&
            h.button
              .key("back")
              .class("link")
              .attrs({ type: "button", "aria-label": "Undo that change" })
              .disabled(model.changing)
              .on("click", CratePageMessage.TookBack())
              .children("Undo"),
        );

    const stage = (crate: Crate, current: NonNullable<Crate["sleeve"]>) => {
      const { release } = current;
      const leaving = model.leaving?.exit;
      const playing = model.watching === current.albumKey;
      const isBusy = leaving !== undefined || model.undoing;
      const styles = crate.trails.filter(({ thread }) => thread.kind === "style").slice(0, 4);
      const holes = rabbitHoles(crate.trails);
      const others = crate.trails
        .filter((trail) => trail.thread.kind !== "style" && !holes.includes(trail))
        .slice(0, 8);
      const onToggle = (thread: ThreadRef, stance: Stance) =>
        toggle(crate.trails.find((trail) => trail.thread.id === thread.id)?.stance ?? "auto")(thread, stance);
      return h.section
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
              .onMount(DockHeight({}).pipe(Mount.map(() => Component.noop)))
              .children(
                listenButton(h, {
                  release,
                  playing,
                  onOpen: CratePageMessage.OpenedVideo({ albumKey: current.albumKey }),
                  onClose: CratePageMessage.ClosedVideo(),
                }),
                h.div
                  .class("actions")
                  .attrs({ role: "group", "aria-label": "Your verdict" })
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
                      .on("click", CratePageMessage.RequestedAside())
                      .children(icon(h, "later")),
                    h.button
                      .class("verdict pass")
                      .attr("type", "button")
                      .on("click", CratePageMessage.RequestedVote({ verdict: "pass" }))
                      .children(icon(h, "pass"), "Pass"),
                    h.button
                      .class("verdict like")
                      .attr("type", "button")
                      .on("click", CratePageMessage.RequestedVote({ verdict: "like" }))
                      .children(icon(h, "like"), "Like"),
                  ),
              ),
          ),
          h.div
            .class("details")
            .key(current.albumKey)
            .onMount(
              RecordShown({ albumKey: current.albumKey }).pipe(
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
        .class(`empty ${dig.digging ? "busy" : ""}`)
        .onMount(
          RecordShown({ albumKey: null }).pipe(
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

    const page = (crate: Crate) => [
      top(crate),
      meter(crate),
      news(crate),
      steeringPanel(h, crate, {
        isBusy: model.leaving !== null || model.undoing,
        onClear: CratePageMessage.ClearedDirection(),
        onSkip: CratePageMessage.RequestedAside(),
        onDig: CratePageMessage.RequestedDig(),
        onUnfollow: (thread) => CratePageMessage.ToggledThread({ thread, stance: "auto", was: "more" }),
      }),
      crate.sleeve === null ? nothingLeft(crate) : stage(crate, crate.sleeve),
      crate.sleeve !== null &&
        h.div
          .class("hint")
          .attr("aria-hidden", "true")
          .children(h.span("←  Pass"), h.span("Drag the sleeve or use the arrow keys"), h.span("Like  →")),
      crate.next !== null &&
        crate.next.coverUrl !== null &&
        h.img
          .class("preload")
          .attrs({ src: crate.next.coverUrl, alt: "", "aria-hidden": "true", referrerpolicy: "no-referrer" }),
      digLine(crate),
      TuneDialog(h, {
        props: { open: model.tuning, direction: crate.direction },
        onEmit: {
          Closed: () => CratePageMessage.ClosedTune(),
          Steered: ({ before, notice }) =>
            CratePageMessage.Steered({ notice, before: { _tag: "Direction", direction: before } }),
        },
      }),
    ];

    // The judged record stays up until it has left, whatever the crate says by then.
    const shown = model.leaving?.crate ?? loaded;
    const problems = [
      model.problem,
      isDown && "Picky’s service did not answer. Check that it is running. This page keeps trying.",
      AsyncResult.isFailure(h.queries.history) && "Your votes could not be loaded, so Undo is off for now.",
    ].filter((text) => typeof text === "string");
    return h.div.class("crate").children(
      problems.map((text) => h.p.key(text).class("problem").attr("role", "alert").children(text)),
      shown === undefined ? !isDown && h.p.class("loading").children("Opening the crate…") : page(shown),
    );
  },
  subscriptions: () => [
    HtmlSubscription.keySequences([
      { key: "ArrowLeft", message: CratePageMessage.RequestedVote({ verdict: "pass" }) },
      { key: "ArrowRight", message: CratePageMessage.RequestedVote({ verdict: "like" }) },
      { key: "n", message: CratePageMessage.RequestedAside() },
      { key: "u", message: CratePageMessage.RequestedUndo() },
      { key: "z", message: CratePageMessage.RequestedUndo() },
      { key: "Escape", message: CratePageMessage.PressedEscape() },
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

import { AlbumKey, Crate, type DigStatus, Stance, ThreadRef, Verdict, type Vote } from "@picky/contracts";
import { DateTime, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Collapsible, Swipe } from "effect/ui/kit";

import { CastVote } from "../commands/cast-vote.ts";
import { DigNow } from "../commands/dig-now.ts";
import { Refresh } from "../commands/refresh.ts";
import { SetThread } from "../commands/set-thread.ts";
import { SteerDig } from "../commands/steer-dig.ts";
import { UndoVote } from "../commands/undo-vote.ts";
import { CrateQuery } from "../queries/crate-query.ts";
import { HistoryQuery } from "../queries/history-query.ts";
import { AppRoute } from "../routes.ts";
import { failureText } from "../services/api.ts";
import { icon } from "../ui/icon.ts";
import { RecordShown } from "../ui/record-shown.ts";
import { SwipeSleeve } from "../ui/swipe.ts";
import { lastingText, readingText } from "./direction.ts";
import { evidenceList, laneText, pressingOf, stanceNotice, stanceText, notice } from "./facts.ts";
import { listenLinks, VideoPanel, WatchButton } from "./listen.ts";
import { cover, vinyl } from "./sleeve.ts";
import { TuneDialog } from "./tune-dialog.ts";

const CratePageMessage = UiSchema.TaggedEnum({
  RequestedVote: { verdict: Verdict },
  MovedSleeve: { event: Swipe.Event },
  RequestedUndo: {},
  ToggledEvidence: { open: Schema.Boolean },
  ToggledThread: { thread: ThreadRef, stance: Stance },
  OpenedVideo: { albumKey: AlbumKey },
  CameUp: { albumKey: Schema.NullOr(AlbumKey) },
  ClosedVideo: {},
  PressedEscape: {},
  OpenedTune: {},
  ClosedTune: {},
  ClearedDirection: {},
  RequestedDig: {},
  LeftScreen: {},
  Voted: { title: Schema.String },
  BroughtBack: { title: Schema.String, verdict: Verdict },
  Noted: { notice: Schema.String },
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

const MAX_SEGMENTS = 14;

export const CratePageNoDeps = Html.component({
  name: "CratePage",
  model: Schema.Struct({
    /** A judged record on its way out, with the crate it was judged in. */
    leaving: Schema.NullOr(
      Schema.Struct({ crate: Crate, verdict: Verdict, gone: Schema.Boolean, saved: Schema.Boolean }),
    ),
    undoing: Schema.Boolean,
    /** Which side the record on screen came from. Undo brings one back from where it went. */
    entrance: Schema.Literals(["next", "like", "pass"]),
    /** The record whose player is open. Another tab can change the one on top, which must not start to play. */
    watching: Schema.NullOr(AlbumKey),
    evidenceOpen: Schema.Boolean,
    tuning: Schema.Boolean,
    notice: Schema.String,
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
    evidenceOpen: false,
    tuning: false,
    notice: "",
    problem: null,
  }),
  update: ($, message) => {
    const { leaving } = $.model;
    const crate = lastCrate($.queries.crate);
    // One decision at a time. Keys, buttons and swipes all wait for it.
    const isBusy = leaving !== null || $.model.undoing;

    const vote = (verdict: Verdict) => {
      const sleeve = crate?.sleeve;
      if (isBusy || crate === undefined || sleeve === null || sleeve === undefined) return $.model;
      return $.evolve({
        leaving: { crate, verdict, gone: false, saved: false },
        watching: null,
        problem: null,
        notice: "",
      }).run(
        HtmlCommand.waitForAnimations(RecordOnStage, () => CratePageMessage.LeftScreen()),
        CastVote.make({ albumKey: sleeve.albumKey, verdict }).pipe(
          Command.match({
            onSuccess: ({ title }) => CratePageMessage.Voted({ title }),
            onFailure: failed,
          }),
          Command.afterRefetch("5 seconds"),
        ),
      );
    };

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
      RequestedVote: ({ verdict }) => vote(verdict),
      MovedSleeve: ({ event }) =>
        event._tag === "Dismissed" ? vote(event.direction === "right" ? "like" : "pass") : $.model,
      RequestedUndo: () => {
        const last = latestVote($.queries.history);
        if (isBusy || last === undefined) return $.model;
        return $.evolve({ undoing: true, problem: null, notice: "" }).run(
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
      ToggledThread: ({ stance, thread }) =>
        $.evolve({ problem: null }).run(
          SetThread.make({ thread, stance }).pipe(
            Command.match({
              onSuccess: () => CratePageMessage.Noted({ notice: stanceNotice(thread, stance) }),
              onFailure: failed,
            }),
          ),
        ),
      OpenedVideo: ({ albumKey }) => (leaving === null ? $.evolve({ watching: albumKey }) : $.model),
      // Coming back to a record later must not start its player again.
      CameUp: ({ albumKey }) =>
        $.model.watching === null || $.model.watching === albumKey ? $.model : $.evolve({ watching: null }),
      ClosedVideo: closeVideo,
      PressedEscape: () => ($.model.watching === null ? $.model : closeVideo()),
      OpenedTune: () => $.evolve({ tuning: true }),
      ClosedTune: () => $.evolve({ tuning: false }),
      ClearedDirection: () =>
        $.evolve({ problem: null }).run(
          SteerDig.make({ text: null, scope: "crate" }).pipe(
            Command.match({
              onSuccess: () => CratePageMessage.Noted({ notice: "Back to a little of everything." }),
              onFailure: failed,
            }),
          ),
        ),
      RequestedDig: () =>
        $.evolve({ problem: null }).run(
          DigNow.make({ force: true, wait: false }).pipe(
            Command.match({
              onSuccess: () => CratePageMessage.Noted({ notice: "" }),
              onFailure: failed,
            }),
          ),
        ),
      LeftScreen: () => depart({ gone: true }),
      Voted: ({ title }) => depart({ saved: true }, `${verdictText[leaving?.verdict ?? "like"]} ${title}.`),
      BroughtBack: ({ title, verdict }) =>
        $.evolve({
          undoing: false,
          watching: null,
          evidenceOpen: false,
          entrance: verdict,
          notice: `${title} is back.`,
        }),
      Noted: ({ notice }) => $.evolve({ notice, tuning: false }),
      Failed: ({ reason, stale }) => {
        const next = $.evolve({ leaving: null, undoing: false, notice: "", problem: reason });
        return stale ? next.run(Refresh.make({}).pipe(Command.asNoop)) : next;
      },
    });
  },
  view: (h, model) => {
    const loaded = lastCrate(h.queries.crate);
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
              ? `Last dig looked at ${last.looked} records and added ${last.added}.${mode === "live" ? retry : ""}`
              : `${last.problem}${retry}`,
          digButton(dig),
          h.span(
            mode === "fixture"
              ? "Fixture mode: every record here is invented."
              : "Real releases from Discogs. Videos are links from its community.",
          ),
        );
    };

    const threadChips = ({ threads }: Crate, kinds: ReadonlyArray<ThreadRef["kind"]>, limit: number) =>
      threads
        .filter(({ thread }) => kinds.includes(thread.kind))
        .slice(0, limit)
        .map(({ stance, thread }) =>
          h.button
            .key(thread.id)
            .class("chip")
            .attrs({
              type: "button",
              "aria-label": `More ${thread.name}`,
              "aria-pressed": `${stance !== "auto"}`,
              title: stance === "auto" ? `Ask for more ${thread.name}` : `Leave ${thread.name} to your votes`,
            })
            .on(
              "click",
              CratePageMessage.ToggledThread({ thread, stance: stance === "auto" ? "more" : "auto" }),
            )
            .children(
              thread.name,
              h.span
                .class("chip-mark")
                .children(stance === "auto" ? "+" : stance === "more" ? "✓" : stanceText[stance]),
            ),
        );

    const meter = ({ remaining, total }: Crate) => {
      const waiting = Math.min(remaining, MAX_SEGMENTS - 2);
      const past = Math.min(total - remaining, MAX_SEGMENTS - waiting);
      return h.div
        .class("meter")
        .attr("aria-hidden", "true")
        .children(
          Array.from({ length: past + waiting }, (_, position) =>
            h.i.key(`${position}`).class(position < past ? "past" : position === past && "now"),
          ),
        );
    };

    const direction = ({ direction: current }: Crate) =>
      current !== null &&
      h.p
        .class("direction")
        .children(
          h.strong(`“${current.text}”`),
          h.span(`${readingText(current.reading)}. ${lastingText(current)}.`),
          h.button
            .class("link")
            .attr("type", "button")
            .on("click", CratePageMessage.ClearedDirection())
            .children("Clear"),
        );

    const top = (crate: Crate) =>
      h.div.class("top").children(
        h.div
          .class("section-title")
          .children(
            h.h1("Today’s crate"),
            h.span.class("mono").children(crate.remaining === 0 ? "" : `${crate.remaining} to go`),
          ),
        h.button
          .class(`outlined ${crate.direction === null ? "" : "tuned"}`)
          .attr("type", "button")
          .on("click", CratePageMessage.OpenedTune())
          .children(icon(h, "tune"), h.span("Tune the dig")),
      );

    const stage = (crate: Crate, current: NonNullable<Crate["sleeve"]>) => {
      const { release } = current;
      const leaving = model.leaving?.verdict;
      const playing = model.watching === current.albumKey;
      const isBusy = leaving !== undefined || model.undoing;
      const people = threadChips(crate, ["player", "artist", "label", "place"], 8);
      return h.section
        .class("stage")
        .attr("aria-label", "The record on top")
        .children(
          h.div.class(playing ? "artboard artboard-video" : "artboard").children(
            playing
              ? VideoPanel(h, {
                  key: current.albumKey,
                  props: { release },
                  onEmit: { Closed: () => CratePageMessage.ClosedVideo() },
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
          h.div.class("info").children(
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
                h.h2(release.title),
                h.p.class("artist").children(release.artist),
                h.div
                  .class("chips")
                  .attrs({ role: "group", "aria-label": "Ask for more of a style" })
                  .children(threadChips(crate, ["style"], 4)),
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
                        parts
                          .root(h.div.class("evidence"))
                          .children(
                            parts.trigger(h.button.class("link")).children("Why this record"),
                            parts
                              .panel(h.div.class("evidence-panel"))
                              ?.children(
                                evidenceList(h, current),
                                people.length > 0 && [
                                  h.p.key("follow").class("mono").children("Follow a thread"),
                                  h.div.key("people").class("chips").children(people),
                                ],
                              ),
                          ),
                    }),
                  ),
                ),
                listenLinks(h, {
                  release,
                  playing,
                  onOpen: CratePageMessage.OpenedVideo({ albumKey: current.albumKey }),
                  onClose: CratePageMessage.ClosedVideo(),
                }),
              ),
            h.div
              .class("actions")
              .attrs({ role: "group", "aria-label": "Your verdict" })
              .children(
                undo,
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
      direction(crate),
      crate.sleeve === null ? nothingLeft(crate) : stage(crate, crate.sleeve),
      crate.sleeve !== null &&
        h.div
          .class("hint")
          .attr("aria-hidden", "true")
          .children(h.span("←  Pass"), h.span("Drag the sleeve or use the arrow keys"), h.span("Like  →")),
      crate.nextCoverUrl !== null &&
        h.img
          .class("preload")
          .attrs({ src: crate.nextCoverUrl, alt: "", "aria-hidden": "true", referrerpolicy: "no-referrer" }),
      digLine(crate),
      TuneDialog(h, {
        props: { open: model.tuning, direction: crate.direction },
        onEmit: {
          Closed: () => CratePageMessage.ClosedTune(),
          Steered: ({ notice }) => CratePageMessage.Noted({ notice }),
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
      notice(h, model.notice),
    );
  },
  subscriptions: () => [
    HtmlSubscription.keySequences([
      { key: "ArrowLeft", message: CratePageMessage.RequestedVote({ verdict: "pass" }) },
      { key: "ArrowRight", message: CratePageMessage.RequestedVote({ verdict: "like" }) },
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
      UndoVote.layer,
      SetThread.layer,
      SteerDig.layer,
      DigNow.layer,
      Refresh.layer,
    ),
  ),
);

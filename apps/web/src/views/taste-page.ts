import {
  type Direction,
  DirectionScope,
  EarlierDirection,
  Stance,
  type Taste,
  type Thread,
  type ThreadKind,
  ThreadRef,
} from "@picky/contracts";
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlFiles } from "effect/ui/html";

import { ForgetCollection } from "../commands/forget-collection.ts";
import { ImportCollection } from "../commands/import-collection.ts";
import { SetThread } from "../commands/set-thread.ts";
import { SteerDig } from "../commands/steer-dig.ts";
import { TasteQuery } from "../queries/taste-query.ts";
import { failureText } from "../services/api.ts";
import { icon } from "../ui/icon.ts";
import { InView } from "../ui/in-view.ts";
import { Overlay } from "../ui/overlay.ts";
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
  send,
  undoOf,
} from "./changes.ts";
import { lastingText, readingText } from "./direction.ts";
import { joined, notice, stanceNotice, stanceText, turnedText } from "./facts.ts";
import { TuneDialog } from "./tune-dialog.ts";

const TastePageMessage = UiSchema.TaggedEnum({
  ChoseStance: { thread: ThreadRef, stance: Stance },
  ChoseEarlier: { earlier: EarlierDirection },
  ClearedDirection: { shown: Schema.String, from: Schema.Literals(["page", "dialog"]) },
  TookBack: {},
  ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  ReadFile: { csv: Schema.String },
  RequestedForget: {},
  ToggledAll: {},
  OpenedTune: {},
  ClosedTune: {},
  CollectionChanged: { notice: Schema.String },
  AskedTune: { text: Schema.String, scope: DirectionScope },
  Changed,
  Refused,
  CollectionFailed: { reason: Schema.String },
});

const ReadExport = Command.make("taste/ReadExport", { args: { file: Schema.instanceOf(File) } }, ({ file }) =>
  HtmlFiles.readAsText(file).pipe(
    Effect.match({
      onSuccess: (csv) => TastePageMessage.ReadFile({ csv }),
      onFailure: () => TastePageMessage.CollectionFailed({ reason: "That file could not be read." }),
    }),
  ),
);

/** How much of what the votes say shows at first. The strongest come first. */
const MOST_INFERRED = 6;

const kindText: Record<ThreadKind, string> = {
  style: "Style",
  player: "Player",
  label: "Label",
  artist: "Artist",
  place: "Place and time",
};

const failed = (error: { readonly _tag: string; readonly message: string }) =>
  TastePageMessage.CollectionFailed({ reason: failureText(error) });

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** What an explicit choice does, for as long as it stands. */
const stanceMeaning: Record<Stance, string> = {
  auto: "",
  more: "Following. Digs look for more, until you stop.",
  explore: "Exploring. Digs try it in other places, until you stop.",
  less: "Less. Other records come first, until you change it.",
  pause: "Paused. No records like this, until you change it.",
};

/** Only a style is tried elsewhere. Anything else that was once chosen to explore just ranks a little higher. */
const meaningOf = ({ stance, thread }: Thread) =>
  stance === "explore" && thread.kind !== "style"
    ? "Exploring. Records like this come a little sooner, until you stop."
    : stanceMeaning[stance];

/**
 * The choices for a thread. Exploring tries a style in other countries, which
 * means nothing for a player or a label, so those only show it when it was chosen.
 */
const stancesFor = ({ stance: chosen, thread }: Thread) =>
  Stance.literals.filter((stance) => stance !== "explore" || thread.kind === "style" || chosen === stance);

/** What a thread rests on, so the listener can judge it. */
const reasons = ({ albums, liked, owned, passed }: Thread) =>
  joined([
    liked > 0 ? `${liked} liked` : null,
    passed > 0 ? `${passed} passed` : null,
    owned > 0 ? `${owned} owned` : null,
    albums.length > 0 ? albums.join(", ") : null,
  ]);

/** What the listener's own choices come to, in a sentence. */
const askedText = (direction: Direction | null, chosen: ReadonlyArray<Thread>) => {
  const follows = chosen.filter(({ stance }) => stance === "more").length;
  if (direction !== null && direction.reading.search !== "") {
    return follows === 0
      ? "Digs look here first."
      : "Digs look for your direction first, then for what you follow.";
  }
  if (follows > 0) return "Digs look for what you follow first, then go by your votes.";
  return direction !== null || chosen.length > 0
    ? "Digs follow your votes, within what you said here."
    : "Nothing in particular yet. Digs follow your likes and try a few side steps. Point them somewhere, or follow a player, a label or a style on any record.";
};

export const TastePageNoDeps = Html.component({
  name: "TastePage",
  model: Schema.Struct({
    /** Whether the whole list of what the votes say is open. */
    all: Schema.Boolean,
    /** Whether a collection is being read or forgotten. One at a time, so a slow import does not undo a Forget. */
    collecting: Schema.Boolean,
    /** How that went. It shows next to the file picker, apart from the changes and their Undo. */
    collected: Schema.NullOr(Schema.Struct({ text: Schema.String, isProblem: Schema.Boolean })),
    changes: Changes,
    problem: Schema.NullOr(Schema.String),
  }),
  message: TastePageMessage,
  queries: { taste: { query: TasteQuery, args: () => ({}) } },
}).make({
  init: () => ({ all: false, collecting: false, collected: null, changes: noChanges, problem: null }),
  update: ($, message) => {
    const change = (change: Change, notice: string | null, from: "page" | "dialog" = "page") => {
      const changes = send($.model.changes, from);
      return $.evolve({ problem: null, changes }).run(
        callFor(changes, change, notice, {
          changed: TastePageMessage.Changed,
          refused: TastePageMessage.Refused,
        }),
      );
    };
    return TastePageMessage.match(message, {
      ChoseStance: ({ stance, thread }) =>
        change({ _tag: "Thread", thread, stance }, stanceNotice(thread, stance)),
      ChoseEarlier: ({ earlier }) => change({ _tag: "Direction", to: earlier }, turnedText(earlier.text)),
      ClearedDirection: ({ from, shown }) => change(clearing(shown), turnedText(null), from),
      TookBack: () => {
        const { before } = $.model.changes;
        return before === null ? $.model : change(undoOf(before), null);
      },
      ChoseFiles: ({ files: [file] }) =>
        file === undefined || $.model.collecting
          ? $.model
          : $.evolve({ collected: null, collecting: true }).run(ReadExport.make({ file })),
      ReadFile: ({ csv }) =>
        $.run(
          ImportCollection.make({ csv }).pipe(
            Command.match({
              onSuccess: ({ owned, skippedRows }) =>
                TastePageMessage.CollectionChanged({
                  notice: `Picky will skip the ${plural(owned, "record", "records")} you own.${
                    skippedRows === 0 ? "" : ` ${plural(skippedRows, "row", "rows")} could not be read.`
                  }`,
                }),
              onFailure: failed,
            }),
          ),
        ),
      RequestedForget: () =>
        $.model.collecting
          ? $.model
          : $.evolve({ collected: null, collecting: true }).run(
              ForgetCollection.make({}).pipe(
                Command.match({
                  onSuccess: () =>
                    TastePageMessage.CollectionChanged({ notice: "Your collection is forgotten." }),
                  onFailure: failed,
                }),
              ),
            ),
      ToggledAll: () => $.evolve({ all: !$.model.all }),
      OpenedTune: () => $.evolve({ changes: openTune($.model.changes) }),
      ClosedTune: () => $.evolve({ changes: closeTune($.model.changes) }),
      AskedTune: (to) => change({ _tag: "Direction", to }, turnedText(to.text), "dialog"),
      CollectionChanged: ({ notice }) =>
        $.evolve({ collecting: false, collected: { text: notice, isProblem: false } }),
      Changed: (done) => $.evolve({ changes: answer($.model.changes, done) }),
      Refused: (refusal) => $.evolve(refuse($.model.changes, refusal)),
      CollectionFailed: ({ reason }) =>
        $.evolve({ collecting: false, collected: { text: reason, isProblem: true } }),
    });
  },
  view: (h, model) => {
    const row = (entry: Thread) =>
      h.li
        .key(entry.thread.id)
        .class("thread")
        .children(
          h.div(
            h.p.class("mono").children(kindText[entry.thread.kind]),
            h.h3.attr("dir", "auto").children(entry.thread.name),
            meaningOf(entry) !== "" && h.p.key("means").class("thread-means").children(meaningOf(entry)),
            reasons(entry) !== "" && h.p.key("why").class("thread-why").children(reasons(entry)),
          ),
          h.div
            .class("stances")
            .attrs({ role: "group", "aria-label": `How much ${entry.thread.name}` })
            .children(
              stancesFor(entry).map((stance) =>
                h.button
                  .key(stance)
                  .attrs({ type: "button", "aria-pressed": `${entry.stance === stance}` })
                  .on("click", TastePageMessage.ChoseStance({ thread: entry.thread, stance }))
                  .children(stanceText[stance]),
              ),
            ),
        );

    const page = (taste: Taste) => {
      const chosen = taste.threads.filter(({ stance }) => stance !== "auto");
      const inferred = taste.threads.filter(({ stance }) => stance === "auto");
      return [
        h.section
          .key("asked")
          .class("panel")
          .children(
            h.h2("What you asked for"),
            h.p(askedText(taste.direction, chosen)),
            taste.direction !== null &&
              h.div
                .key(`direction-${taste.direction.text}`)
                .class("thread")
                .children(
                  h.div(
                    h.p.class("mono").children("Direction"),
                    h.h3.attr("dir", "auto").children(`“${taste.direction.text}”`),
                    h.p.class("thread-means").children(`${lastingText(taste.direction)}.`),
                    h.p.class("thread-why").children(readingText(taste.direction.reading)),
                  ),
                  h.button
                    .class("outlined")
                    .attr("type", "button")
                    .on(
                      "click",
                      TastePageMessage.ClearedDirection({ shown: taste.direction.text, from: "page" }),
                    )
                    .children("Clear it"),
                ),
            chosen.length > 0 && h.ul.key("chosen").class("threads").children(chosen.map(row)),
            h.div
              .key("tune")
              .class("panel-actions")
              .children(
                h.button
                  .class("outlined")
                  .attr("type", "button")
                  .on("click", TastePageMessage.OpenedTune())
                  .children(icon(h, "tune"), taste.direction === null ? "Tune the dig" : "Change direction"),
              ),
            taste.earlier.length > 0 &&
              h.div
                .key("earlier")
                .class("earlier")
                .children(
                  h.p.class("mono").children("Go back to"),
                  h.div
                    .class("chips")
                    .children(
                      taste.earlier.map((earlier) =>
                        h.button
                          .key(earlier.text)
                          .class("chip")
                          .attrs({ type: "button", dir: "auto" })
                          .on("click", TastePageMessage.ChoseEarlier({ earlier }))
                          .children(h.span(earlier.text)),
                      ),
                    ),
                ),
          ),
        h.section
          .key("threads")
          .class("panel")
          .children(
            h.h2("What your votes say"),
            h.p(
              "What the records you liked have in common. A pass is about one record, so it takes several to count against anything here.",
            ),
            inferred.length === 0
              ? h.p
                  .class("thread-why")
                  .children(
                    taste.liked === 0
                      ? "Nothing yet. Like a few records and it shows up here."
                      : "Nothing else yet.",
                  )
              : h.ul
                  .key("inferred")
                  .class("threads")
                  .children((model.all ? inferred : inferred.slice(0, MOST_INFERRED)).map(row)),
            inferred.length > MOST_INFERRED &&
              h.button
                .key("all")
                .class("link")
                .attrs({ type: "button", "aria-expanded": `${model.all}` })
                .on("click", TastePageMessage.ToggledAll())
                .children(model.all ? "Show fewer" : `Show all ${inferred.length}`),
          ),
        h.section
          .key("collection")
          .class("panel")
          .children(
            h.h2("What you already own"),
            h.p(
              taste.owned === 0
                ? "Give Picky your Discogs collection export and it skips those records. The whole file goes to your own Picky service, which keeps only the artist, title, label and release id of each record."
                : `Picky skips the ${plural(taste.owned, "record", "records")} from your export, and takes them as a hint of what you know.`,
            ),
            model.collected !== null &&
              h.p
                .key("collected")
                .class(model.collected.isProblem ? "collected problem" : "collected thread-means")
                .attr("role", model.collected.isProblem ? "alert" : "status")
                .onMount(InView({}).pipe(Mount.map(() => Component.noop)))
                .children(model.collected.text),
            h.div
              .key("actions")
              .class("panel-actions")
              .children(
                h.label.class("outlined").children(
                  model.collecting
                    ? "One moment…"
                    : taste.owned === 0
                      ? "Choose the export (CSV)"
                      : "Replace it",
                  h.input
                    .class("visually-hidden")
                    .attrs({ type: "file", accept: ".csv,text/csv", "aria-disabled": `${model.collecting}` })
                    .value("")
                    .on("change", ({ files }) => TastePageMessage.ChoseFiles({ files: [...files] })),
                ),
                taste.owned > 0 &&
                  h.button
                    .class("link")
                    .attr("type", "button")
                    .disabled(model.collecting)
                    .on("click", TastePageMessage.RequestedForget())
                    .children("Forget it"),
              ),
          ),
        TuneDialog(h, {
          key: `tune-${model.changes.opened}`,
          props: {
            open: model.changes.tuning,
            direction: taste.direction,
            busy: model.changes.submitted !== null,
            problem: model.changes.refusal,
          },
          onEmit: {
            Closed: () => TastePageMessage.ClosedTune(),
            Asked: ({ scope, text }) => TastePageMessage.AskedTune({ text, scope }),
            Cleared: ({ shown }) => TastePageMessage.ClearedDirection({ shown, from: "dialog" }),
          },
        }),
      ];
    };

    const taste = Option.getOrUndefined(AsyncResult.value(h.queries.taste));
    return h.div.class("taste").children(
      h.div
        .class("top")
        .children(
          h.div
            .class("section-title")
            .children(
              h.h1("Your taste"),
              h.span
                .class("mono")
                .children(taste === undefined ? "" : `${taste.liked} liked · ${taste.passed} passed`),
            ),
        ),
      model.problem !== null && h.p.class("problem").attr("role", "alert").children(model.problem),
      AsyncResult.isFailure(h.queries.taste) &&
        h.p
          .class("problem")
          .attr("role", "alert")
          .children("Your taste could not be loaded. Reload to try again."),
      taste === undefined
        ? !AsyncResult.isFailure(h.queries.taste) && h.p.class("loading").children("Reading your votes…")
        : page(taste),
      h.div
        .key("news")
        .class(model.changes.notice === "" ? "toast" : "toast shown")
        .onMount(Overlay({}).pipe(Mount.map(() => Component.noop)))
        .children(
          notice(h, model.changes.notice),
          model.changes.before !== null &&
            h.button
              .key("back")
              .class("link")
              .attrs({ type: "button", "aria-label": "Undo that change" })
              .disabled(h.isRunning(SteerDig) || h.isRunning(SetThread))
              .on("click", TastePageMessage.TookBack())
              .children("Undo"),
        ),
    );
  },
});

export const TastePage = TastePageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      TasteQuery.layer,
      SetThread.layer,
      SteerDig.layer,
      ImportCollection.layer,
      ForgetCollection.layer,
    ),
  ),
);

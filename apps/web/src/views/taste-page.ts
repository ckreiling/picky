import { Stance, type Taste, type Thread, type ThreadKind, ThreadRef } from "@picky/contracts";
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlFiles } from "effect/ui/html";

import { ForgetCollection } from "../commands/forget-collection.ts";
import { ImportCollection } from "../commands/import-collection.ts";
import { SetThread } from "../commands/set-thread.ts";
import { TasteQuery } from "../queries/taste-query.ts";
import { failureText } from "../services/api.ts";
import { icon } from "../ui/icon.ts";
import { lastingText, readingText } from "./direction.ts";
import { joined, stanceNotice, stanceText, notice } from "./facts.ts";
import { TuneDialog } from "./tune-dialog.ts";

const TastePageMessage = UiSchema.TaggedEnum({
  ChoseStance: { thread: ThreadRef, stance: Stance },
  ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  ReadFile: { csv: Schema.String },
  RequestedForget: {},
  OpenedTune: {},
  ClosedTune: {},
  Noted: { notice: Schema.String },
  Failed: { reason: Schema.String },
});

const ReadExport = Command.make("taste/ReadExport", { args: { file: Schema.instanceOf(File) } }, ({ file }) =>
  HtmlFiles.readAsText(file).pipe(
    Effect.match({
      onSuccess: (csv) => TastePageMessage.ReadFile({ csv }),
      onFailure: () => TastePageMessage.Failed({ reason: "That file could not be read." }),
    }),
  ),
);

const kindText: Record<ThreadKind, string> = {
  style: "Style",
  player: "Player",
  label: "Label",
  artist: "Artist",
  place: "Place and time",
};

const failed = (error: { readonly _tag: string; readonly message: string }) =>
  TastePageMessage.Failed({ reason: failureText(error) });

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** What a thread rests on, so the listener can judge it. */
const reasons = ({ albums, liked, owned, passed }: Thread) =>
  joined([
    liked > 0 ? `${liked} liked` : null,
    passed > 0 ? `${passed} passed` : null,
    owned > 0 ? `${owned} owned` : null,
    albums.length > 0 ? albums.join(", ") : null,
  ]);

export const TastePageNoDeps = Html.component({
  name: "TastePage",
  model: Schema.Struct({
    tuning: Schema.Boolean,
    notice: Schema.String,
    problem: Schema.NullOr(Schema.String),
  }),
  message: TastePageMessage,
  queries: { taste: { query: TasteQuery, args: () => ({}) } },
}).make({
  init: () => ({ tuning: false, notice: "", problem: null }),
  update: {
    ChoseStance: ($, { stance, thread }) =>
      $.evolve({ problem: null, notice: "" }).run(
        SetThread.make({ thread, stance }).pipe(
          Command.match({
            onSuccess: () => TastePageMessage.Noted({ notice: stanceNotice(thread, stance) }),
            onFailure: failed,
          }),
        ),
      ),
    ChoseFiles: ($, { files: [file] }) =>
      file === undefined
        ? $.model
        : $.evolve({ problem: null, notice: "Reading your collection…" }).run(ReadExport.make({ file })),
    ReadFile: ($, { csv }) =>
      $.run(
        ImportCollection.make({ csv }).pipe(
          Command.match({
            onSuccess: ({ owned, skippedRows }) =>
              TastePageMessage.Noted({
                notice: `Picky will skip the ${plural(owned, "record", "records")} you own.${
                  skippedRows === 0 ? "" : ` ${plural(skippedRows, "row", "rows")} could not be read.`
                }`,
              }),
            onFailure: failed,
          }),
        ),
      ),
    RequestedForget: ($) =>
      $.evolve({ problem: null, notice: "" }).run(
        ForgetCollection.make({}).pipe(
          Command.match({
            onSuccess: () => TastePageMessage.Noted({ notice: "Your collection is forgotten." }),
            onFailure: failed,
          }),
        ),
      ),
    OpenedTune: ($) => $.evolve({ tuning: true }),
    ClosedTune: ($) => $.evolve({ tuning: false }),
    Noted: ($, { notice }) => $.evolve({ notice, tuning: false }),
    Failed: ($, { reason }) => $.evolve({ problem: reason, notice: "" }),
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
            h.p.class("thread-why").children(reasons(entry)),
          ),
          h.div
            .class("stances")
            .attrs({ role: "group", "aria-label": `How much ${entry.thread.name}` })
            .children(
              Stance.literals.map((stance) =>
                h.button
                  .key(stance)
                  .attrs({ type: "button", "aria-pressed": `${entry.stance === stance}` })
                  .on("click", TastePageMessage.ChoseStance({ thread: entry.thread, stance }))
                  .children(stanceText[stance]),
              ),
            ),
        );

    const page = (taste: Taste) => [
      h.section
        .key("direction")
        .class("panel")
        .children(
          h.h2("Where the dig is pointed"),
          taste.direction === null
            ? h.p("Nowhere in particular: Picky follows your likes and tries a few side steps.")
            : h.p(
                h.strong(`“${taste.direction.text}”`),
                ` ${readingText(taste.direction.reading)}. ${lastingText(taste.direction)}.`,
              ),
          h.button
            .class("outlined")
            .attr("type", "button")
            .on("click", TastePageMessage.OpenedTune())
            .children(icon(h, "tune"), "Tune the dig"),
        ),
      h.section
        .key("threads")
        .class("panel")
        .children(
          h.h2("Threads"),
          h.p(
            "What your votes have in common. Auto follows them. A pass is about one record, so it takes several to count against a thread.",
          ),
          taste.threads.length === 0
            ? h.p.class("thread-why").children("None yet. Like a few records and they show up here.")
            : h.ul.class("threads").children(taste.threads.map(row)),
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
          h.div.class("panel-actions").children(
            h.label.class("outlined").children(
              taste.owned === 0 ? "Choose the export (CSV)" : "Replace it",
              h.input
                .class("visually-hidden")
                .attrs({ type: "file", accept: ".csv,text/csv" })
                .value("")
                .on("change", ({ files }) => TastePageMessage.ChoseFiles({ files: [...files] })),
            ),
            taste.owned > 0 &&
              h.button
                .class("link")
                .attr("type", "button")
                .on("click", TastePageMessage.RequestedForget())
                .children("Forget it"),
          ),
        ),
      TuneDialog(h, {
        key: "tune",
        props: { open: model.tuning, direction: taste.direction },
        onEmit: {
          Closed: () => TastePageMessage.ClosedTune(),
          Steered: ({ notice }) => TastePageMessage.Noted({ notice }),
        },
      }),
    ];

    const taste = Option.getOrUndefined(AsyncResult.value(h.queries.taste));
    return h.div
      .class("taste")
      .children(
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
        h.div.key("news").class("floating").children(notice(h, model.notice)),
      );
  },
});

export const TastePage = TastePageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(TasteQuery.layer, SetThread.layer, ImportCollection.layer, ForgetCollection.layer),
  ),
);

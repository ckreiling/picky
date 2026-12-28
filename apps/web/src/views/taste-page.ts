import {
  type Direction,
  EarlierDirection,
  Stance,
  type Taste,
  type Thread,
  type ThreadKind,
  ThreadRef,
} from "@picky/contracts";
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlFiles } from "effect/ui/html";

import { ForgetCollection } from "../commands/forget-collection.ts";
import { ImportCollection } from "../commands/import-collection.ts";
import { SetThread } from "../commands/set-thread.ts";
import { SteerDig } from "../commands/steer-dig.ts";
import { TasteQuery } from "../queries/taste-query.ts";
import { failureText } from "../services/api.ts";
import { icon } from "../ui/icon.ts";
import { Before, steeringTo } from "./before.ts";
import { lastingText, readingText } from "./direction.ts";
import { joined, stanceNotice, stanceText, notice } from "./facts.ts";
import { TuneDialog } from "./tune-dialog.ts";

const TastePageMessage = UiSchema.TaggedEnum({
  ChoseStance: { thread: ThreadRef, stance: Stance, was: Stance },
  ChoseEarlier: { earlier: EarlierDirection },
  ClearedDirection: {},
  TookBack: {},
  ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  ReadFile: { csv: Schema.String },
  RequestedForget: {},
  ToggledAll: {},
  OpenedTune: {},
  ClosedTune: {},
  Noted: { notice: Schema.String },
  Changed: { notice: Schema.String, before: Schema.NullOr(Before) },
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
  TastePageMessage.Failed({ reason: failureText(error) });

const quiet = { problem: null, notice: "", before: null };
const changing = { ...quiet, changing: true };

interface Done {
  readonly notice: string;
  readonly before: Before | null;
}

const setThread = (thread: ThreadRef, stance: Stance, done: Done) =>
  SetThread.make({ thread, stance }).pipe(
    Command.match({ onSuccess: () => TastePageMessage.Changed(done), onFailure: failed }),
    Command.afterRefetch("5 seconds"),
  );

const steer = (input: Parameters<typeof SteerDig.make>[0], done: Done) =>
  SteerDig.make(input).pipe(
    Command.match({ onSuccess: () => TastePageMessage.Changed(done), onFailure: failed }),
    Command.afterRefetch("5 seconds"),
  );

/** The direction as it is before a change, to go back to. */
const directionNow = (result: AsyncResult.AsyncResult<Taste, unknown>): Before => ({
  _tag: "Direction",
  direction: Option.getOrNull(AsyncResult.value(result))?.direction ?? null,
});

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** What an explicit choice does, for as long as it stands. */
const stanceMeaning: Record<Stance, string> = {
  auto: "",
  more: "Following. Digs look for more, until you stop.",
  explore: "Exploring. Digs try it in other places, until you stop.",
  less: "Less. Other records come first, until you change it.",
  pause: "Paused. No records like this, until you change it.",
};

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
    tuning: Schema.Boolean,
    /** Whether the whole list of what the votes say is open. */
    all: Schema.Boolean,
    notice: Schema.String,
    /**
     * Whether a change is on its way. The next one waits until the page shows it, or Undo
     * would go back to what was there before both.
     */
    changing: Schema.Boolean,
    /** What the last change replaced, until the next one. */
    before: Schema.NullOr(Before),
    problem: Schema.NullOr(Schema.String),
  }),
  message: TastePageMessage,
  queries: { taste: { query: TasteQuery, args: () => ({}) } },
}).make({
  init: () => ({ tuning: false, all: false, changing: false, notice: "", before: null, problem: null }),
  update: {
    ChoseStance: ($, { stance, thread, was }) =>
      stance === was || $.model.changing
        ? $.model
        : $.evolve(changing).run(
            setThread(thread, stance, {
              notice: stanceNotice(thread, stance),
              before: { _tag: "Thread", thread, stance: was },
            }),
          ),
    ChoseEarlier: ($, { earlier }) =>
      $.model.changing
        ? $.model
        : $.evolve(changing).run(
            steer(earlier, { notice: "Turned that way.", before: directionNow($.queries.taste) }),
          ),
    ClearedDirection: ($) =>
      $.model.changing
        ? $.model
        : $.evolve(changing).run(
            steer(steeringTo(null), {
              notice: "Back to a little of everything.",
              before: directionNow($.queries.taste),
            }),
          ),
    TookBack: ($) => {
      const { before } = $.model;
      if (before === null || $.model.changing) return $.model;
      const done = { notice: "Back to how it was.", before: null };
      return $.evolve(changing).run(
        before._tag === "Direction"
          ? steer(steeringTo(before.direction), done)
          : setThread(before.thread, before.stance, done),
      );
    },
    ChoseFiles: ($, { files: [file] }) =>
      file === undefined
        ? $.model
        : $.evolve({ ...quiet, notice: "Reading your collection…" }).run(ReadExport.make({ file })),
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
      $.evolve(quiet).run(
        ForgetCollection.make({}).pipe(
          Command.match({
            onSuccess: () => TastePageMessage.Noted({ notice: "Your collection is forgotten." }),
            onFailure: failed,
          }),
        ),
      ),
    ToggledAll: ($) => $.evolve({ all: !$.model.all }),
    OpenedTune: ($) => $.evolve({ tuning: true }),
    ClosedTune: ($) => $.evolve({ tuning: false }),
    Noted: ($, { notice }) => $.evolve({ notice, before: null }),
    Changed: ($, { before, notice }) => $.evolve({ notice, before, tuning: false, changing: false }),
    Failed: ($, { reason }) => $.evolve({ ...quiet, changing: false, problem: reason }),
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
            stanceMeaning[entry.stance] !== "" &&
              h.p.key("means").class("thread-means").children(stanceMeaning[entry.stance]),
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
                  .on(
                    "click",
                    TastePageMessage.ChoseStance({ thread: entry.thread, stance, was: entry.stance }),
                  )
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
                .key("direction")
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
                    .on("click", TastePageMessage.ClearedDirection())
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
            Steered: ({ before, notice }) =>
              TastePageMessage.Changed({ notice, before: { _tag: "Direction", direction: before } }),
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
        .class(model.notice === "" ? "toast" : "toast shown")
        .children(
          notice(h, model.notice),
          model.before !== null &&
            h.button
              .key("back")
              .class("link")
              .attrs({ type: "button", "aria-label": "Undo that change" })
              .disabled(model.changing)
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

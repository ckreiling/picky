import { type Crate, Verdict, type Vote } from "@picky/contracts";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";

import { CastVote } from "../commands/cast-vote.ts";
import { UndoVote } from "../commands/undo-vote.ts";
import { CrateQuery } from "../queries/crate-query.ts";
import { HistoryQuery } from "../queries/history-query.ts";
import { failureText } from "../services/api.ts";
import { icon } from "../ui/icon.ts";
import { record } from "./record.ts";

export const CratePageMessage = UiSchema.TaggedEnum({
  RequestedVote: { verdict: Verdict },
  RequestedUndo: {},
  ToggledEvidence: { open: Schema.Boolean },
  Saved: { notice: Schema.String },
  Failed: { reason: Schema.String },
});

const verdictText: Record<Verdict, string> = { like: "Liked", pass: "Passed on" };

const modeText = {
  fixture: { label: "Fixture", detail: "These records are invented." },
  live: { label: "Live", detail: "Real releases from Discogs." },
} as const;

/**
 * The next record to judge, but only when it is certain. While a vote is being
 * saved or the crate reloads, the record on screen may already be judged.
 */
const currentSleeve = (result: AsyncResult.AsyncResult<Crate, unknown>) =>
  AsyncResult.isSuccess(result) && !result.waiting ? result.value.sleeve : null;

const latestVote = (
  result: AsyncResult.AsyncResult<{ readonly recent: ReadonlyArray<Vote> }, unknown>,
): Vote | undefined =>
  AsyncResult.isSuccess(result) && !result.waiting ? result.value.recent[0] : undefined;

export const CratePageNoDeps = Html.component({
  name: "CratePage",
  model: Schema.Struct({
    evidenceOpen: Schema.Boolean,
    notice: Schema.String,
    problem: Schema.NullOr(Schema.String),
    /** A vote or an undo is on its way. Keys and buttons both wait for it. */
    saving: Schema.Boolean,
  }),
  message: CratePageMessage,
  queries: {
    crate: { query: CrateQuery, args: () => ({}) },
    history: { query: HistoryQuery, args: () => ({}) },
  },
}).make({
  init: () => ({ evidenceOpen: false, notice: "", problem: null, saving: false }),
  update: {
    RequestedVote: ($, { verdict }) => {
      const top = currentSleeve($.queries.crate);
      if ($.model.saving || top === null) return $.model;
      return $.evolve({ problem: null, saving: true }).run(
        CastVote.make({ albumKey: top.albumKey, verdict }).pipe(
          Command.match({
            onSuccess: ({ title }) => CratePageMessage.Saved({ notice: `${verdictText[verdict]} ${title}.` }),
            onFailure: (error) => CratePageMessage.Failed({ reason: failureText(error) }),
          }),
        ),
      );
    },
    RequestedUndo: ($) => {
      const vote = latestVote($.queries.history);
      if ($.model.saving || vote === undefined) return $.model;
      return $.evolve({ problem: null, saving: true }).run(
        UndoVote.make({ voteId: vote.voteId }).pipe(
          Command.match({
            onSuccess: () => CratePageMessage.Saved({ notice: `${vote.title} is back in the crate.` }),
            onFailure: (error) => CratePageMessage.Failed({ reason: failureText(error) }),
          }),
        ),
      );
    },
    ToggledEvidence: ($, { open }) => $.evolve({ evidenceOpen: open }),
    Saved: ($, { notice }) => $.evolve({ notice, evidenceOpen: false, saving: false }),
    Failed: ($, { reason }) => $.evolve({ problem: reason, notice: "", saving: false }),
  },
  view: (h, model) => {
    const canVote = !model.saving && currentSleeve(h.queries.crate) !== null;
    const canUndo = !model.saving && latestVote(h.queries.history) !== undefined;

    const undo = h.button
      .class("button button-round")
      .attrs({ type: "button", "aria-label": "Undo the last vote" })
      .disabled(!canUndo)
      .on("click", CratePageMessage.RequestedUndo())
      .children(icon(h, "undo"));

    const vote = (verdict: Verdict, label: string) =>
      h.button
        .class(`button button-${verdict}`)
        .attr("type", "button")
        .disabled(!canVote)
        .on("click", CratePageMessage.RequestedVote({ verdict }))
        .children(icon(h, verdict), label);

    const finished = ({ mode, total }: Crate) =>
      h.section
        .class("finished")
        .children(
          h.h1(total === 0 ? "The crate is empty." : "That's the crate."),
          h.p(
            total > 0
              ? `You went through all ${total} records.`
              : mode === "live"
                ? "Digging for real records comes later. Until then, try `picky search` or fixture mode."
                : "Restart the service to stock it.",
          ),
          canUndo && undo,
        );

    const page = (crate: Crate) => {
      const judged = crate.total - crate.remaining;
      return h.div.class("page").children(
        h.div.class("progress").children(
          h.span.class("progress-text").children(`${judged} of ${crate.total} judged`),
          h.progress.attrs({
            max: `${Math.max(crate.total, 1)}`,
            value: `${judged}`,
            "aria-label": "Crate progress",
          }),
        ),
        crate.sleeve === null
          ? finished(crate)
          : record(h, {
              sleeve: crate.sleeve,
              evidenceOpen: model.evidenceOpen,
              onToggleEvidence: (open) => CratePageMessage.ToggledEvidence({ open }),
              controls: h.div
                .class("controls")
                .attrs({ role: "group", "aria-label": "Your verdict" })
                .children(undo, vote("pass", "Pass"), vote("like", "Like")),
            }),
      );
    };

    const badge = AsyncResult.isSuccess(h.queries.crate) && modeText[h.queries.crate.value.mode];
    const likes = AsyncResult.match(h.queries.history, {
      onInitial: () => "",
      onFailure: () => "Likes unavailable",
      onSuccess: ({ value }) => `${value.liked} liked`,
    });

    return h.div.class("shell").children(
      h.header
        .class("bar")
        .children(
          h.span.class("brand").children(h.img.attrs({ src: "/mark.svg", alt: "" }), "Picky"),
          h.span.class("likes").children(likes),
          badge && h.span.class("badge").attr("title", badge.detail).children(badge.label),
        ),
      h.main(
        model.problem !== null && h.p.class("problem").attr("role", "alert").children(model.problem),
        AsyncResult.isFailure(h.queries.history) &&
          h.p
            .class("problem")
            .attr("role", "alert")
            .children("Your votes could not be loaded, so Undo is off. Reload to try again."),
        AsyncResult.builder(h.queries.crate)
          .onInitial(() => h.p.class("loading").children("Opening the crate…"))
          .onFailure(() =>
            h.p
              .class("problem")
              .attr("role", "alert")
              .children("The crate could not be opened. Reload to try again."),
          )
          .onSuccess(page)
          .exhaustive(),
        h.p.class("notice").attr("role", "status").children(model.notice),
      ),
      h.footer(badge && h.span(badge.detail), h.span.class("keys").children("← Pass   → Like   U Undo")),
    );
  },
  subscriptions: () => [
    HtmlSubscription.keySequences([
      { key: "ArrowLeft", message: CratePageMessage.RequestedVote({ verdict: "pass" }) },
      { key: "ArrowRight", message: CratePageMessage.RequestedVote({ verdict: "like" }) },
      { key: "u", message: CratePageMessage.RequestedUndo() },
    ]),
  ],
});

/** The page with its calls to the service. It still needs the client itself. */
export const CratePage = CratePageNoDeps.pipe(
  Component.provide(Layer.mergeAll(CrateQuery.layer, HistoryQuery.layer, CastVote.layer, UndoVote.layer)),
);

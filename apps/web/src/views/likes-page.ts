import { type Like, VoteId } from "@picky/contracts";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { LikesQuery } from "../queries/likes-query.ts";
import { AppRoute } from "../routes.ts";
import { modal } from "./dialog.ts";
import { evidenceList, pressingOf } from "./facts.ts";
import { discogsLink, listenButton, VideoPanel, WatchButton } from "./listen.ts";
import { cover } from "./sleeve.ts";
import { firstSize, spellings } from "../ui/names.ts";

const LikesPageMessage = UiSchema.TaggedEnum({
  OpenedLike: { voteId: VoteId },
  ClosedLike: {},
  OpenedVideo: {},
  ClosedVideo: {},
  FoundBroken: { youtubeId: Schema.String },
  ForgotBroken: {},
});

export const LikesPageNoDeps = Html.component({
  name: "LikesPage",
  model: Schema.Struct({
    selected: Schema.NullOr(VoteId),
    watching: Schema.Boolean,
    /** Videos that turned out not to play here. */
    broken: Schema.Array(Schema.String),
  }),
  message: LikesPageMessage,
  queries: { likes: { query: LikesQuery, args: () => ({}) } },
}).make({
  init: () => ({ selected: null, watching: false, broken: [] }),
  update: {
    OpenedLike: ($, { voteId }) => $.evolve({ selected: voteId, watching: false }),
    ClosedLike: ($) => $.evolve({ selected: null, watching: false }),
    OpenedVideo: ($) => $.evolve({ watching: true }),
    ClosedVideo: ($) =>
      $.evolve({ watching: false }).run(HtmlCommand.focus(WatchButton, () => Component.noop)),
    FoundBroken: ($, { youtubeId }) => $.evolve({ broken: [...$.model.broken, youtubeId] }),
    ForgotBroken: ($) => $.evolve({ broken: [] }),
  },
  view: (h, model) => {
    const loaded = Option.getOrUndefined(AsyncResult.value(h.queries.likes));
    const likes = loaded?.likes ?? [];
    const selected = likes.find(({ voteId }) => voteId === model.selected);

    const details = ({ sleeve }: Like) => {
      const { note, release } = sleeve;
      return [
        model.watching
          ? VideoPanel(h, {
              key: "video",
              props: { release, broken: model.broken },
              onEmit: {
                Closed: () => LikesPageMessage.ClosedVideo(),
                Failed: ({ youtubeId }) => LikesPageMessage.FoundBroken({ youtubeId }),
                Forgot: () => LikesPageMessage.ForgotBroken(),
              },
            })
          : h.div.key("cover").class("chosen-cover").children(cover(h, release)),
        h.h2.key("title").class(firstSize(release.title)).children(spellings(h, release.title)),
        h.p.key("artist").class("artist").children(spellings(h, release.artist)),
        h.p.key("spec").class("mono spec").children(pressingOf(release)),
        h.div
          .key("listen")
          .class("listen-row")
          .children(
            listenButton(h, {
              release,
              playing: model.watching,
              onOpen: LikesPageMessage.OpenedVideo(),
              onClose: LikesPageMessage.ClosedVideo(),
            }),
            discogsLink(h, release),
          ),
        h.p.key("note").children(note),
        evidenceList(h, sleeve),
      ];
    };

    return h.div.class("likes").children(
      h.div
        .class("top")
        .children(
          h.div
            .class("section-title")
            .children(
              h.h1("Your likes"),
              h.span.class("mono").children(likes.length === 0 ? "" : `${likes.length}`),
            ),
          h.a.class("outlined").attr("href", AppRoute.Dig.href()).children("Back to digging"),
        ),
      AsyncResult.isFailure(h.queries.likes) &&
        h.p
          .class("problem")
          .attr("role", "alert")
          .children("Your likes could not be loaded. Reload to try again."),
      loaded === undefined
        ? !AsyncResult.isFailure(h.queries.likes) && h.p.class("loading").children("Opening your likes…")
        : likes.length === 0
          ? h.section
              .class("empty")
              .children(
                h.img.attrs({ src: "/mark.svg", alt: "" }),
                h.h2("Nothing here yet."),
                h.p("Like a record and it stays here, ready to hear again."),
              )
          : h.ul.class("grid").children(
              likes.map(({ sleeve, voteId }) =>
                h.li.key(`${voteId}`).children(
                  h.button
                    .attrs({
                      type: "button",
                      "aria-label": `${sleeve.release.title} by ${sleeve.release.artist}`,
                    })
                    .on("click", LikesPageMessage.OpenedLike({ voteId }))
                    .children(
                      cover(h, sleeve.release),
                      h.strong.children(spellings(h, sleeve.release.title)),
                      h.span.children(spellings(h, sleeve.release.artist)),
                    ),
                ),
              ),
            ),
      modal(h, {
        open: selected !== undefined,
        label: selected?.sleeve.release.title ?? "A liked record",
        onClose: LikesPageMessage.ClosedLike(),
        children: selected !== undefined && details(selected),
      }),
    );
  },
});

export const LikesPage = LikesPageNoDeps.pipe(Component.provide(LikesQuery.layer));

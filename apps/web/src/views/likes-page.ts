import { type Like, VoteId } from "@picky/contracts";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { LikesQuery } from "../queries/likes-query.ts";
import { AppRoute } from "../routes.ts";
import { modal } from "./dialog.ts";
import { evidenceList, pressingOf } from "./facts.ts";
import { listenLinks, VideoPanel, WatchButton } from "./listen.ts";
import { cover } from "./sleeve.ts";

const LikesPageMessage = UiSchema.TaggedEnum({
  OpenedLike: { voteId: VoteId },
  ClosedLike: {},
  OpenedVideo: {},
  ClosedVideo: {},
});

export const LikesPageNoDeps = Html.component({
  name: "LikesPage",
  model: Schema.Struct({
    selected: Schema.NullOr(VoteId),
    watching: Schema.Boolean,
  }),
  message: LikesPageMessage,
  queries: { likes: { query: LikesQuery, args: () => ({}) } },
}).make({
  init: () => ({ selected: null, watching: false }),
  update: {
    OpenedLike: (_, { voteId }) => ({ selected: voteId, watching: false }),
    ClosedLike: () => ({ selected: null, watching: false }),
    OpenedVideo: ($) => $.evolve({ watching: true }),
    ClosedVideo: ($) =>
      $.evolve({ watching: false }).run(HtmlCommand.focus(WatchButton, () => Component.noop)),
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
              props: { release },
              onEmit: { Closed: () => LikesPageMessage.ClosedVideo() },
            })
          : h.div.key("cover").class("chosen-cover").children(cover(h, release)),
        h.h2.key("title").children(release.title),
        h.p.key("artist").class("artist").children(release.artist),
        h.p.key("spec").class("mono spec").children(pressingOf(release)),
        listenLinks(h, {
          release,
          playing: model.watching,
          onOpen: LikesPageMessage.OpenedVideo(),
          onClose: LikesPageMessage.ClosedVideo(),
        }),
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
                      h.strong(sleeve.release.title),
                      h.span(sleeve.release.artist),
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

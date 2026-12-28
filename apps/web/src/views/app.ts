import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { CrateQuery } from "../queries/crate-query.ts";
import { HistoryQuery } from "../queries/history-query.ts";
import { AppRoute } from "../routes.ts";
import { CratePage } from "./crate-page.ts";
import { LikesPage } from "./likes-page.ts";
import { TastePage } from "./taste-page.ts";

const AppMessage = UiSchema.TaggedEnum({ ChangedRoute: { route: AppRoute } });

const titles = { Dig: "Dig", Likes: "Likes", Taste: "Taste", NotFound: "Not found" } as const;

const modeText = {
  fixture: { label: "Fixture", detail: "The records are invented" },
  live: { label: "Live", detail: "Real releases from Discogs" },
} as const;

/** The frame around every page. Leaving a page stops what it was playing. */
export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage,
  queries: {
    crate: { query: CrateQuery, args: () => ({}) },
    history: { query: HistoryQuery, args: () => ({}) },
  },
})
  .make({
    init: ($) => ({ route: $.props.route }),
    update: { ChangedRoute: (_, { route }) => ({ route }) },
    subscriptions: ({ model }) => [
      Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    ],
    head: ({ model }) => [Head.title(`${titles[model.route._tag]} · Picky`)],
    view: (h, { route }) => {
      const mode = Option.getOrUndefined(AsyncResult.value(h.queries.crate))?.mode;
      const liked = Option.getOrUndefined(AsyncResult.value(h.queries.history))?.liked ?? 0;
      const link = (tag: "Dig" | "Likes" | "Taste", badge?: number) =>
        h.a
          .key(tag)
          .attrs({ href: AppRoute[tag].href(), "aria-current": route._tag === tag ? "page" : undefined })
          .children(
            titles[tag],
            badge !== undefined && badge > 0 && h.span.class("count").children(`${badge}`),
          );
      return h.div.class("shell").children(
        h.header(
          h.div.class("bar").children(
            h.a
              .class("brand")
              .attr("href", AppRoute.Dig.href())
              .children(h.img.attrs({ src: "/mark.svg", alt: "" }), "Picky"),
            h.nav.attr("aria-label", "Pages").children(link("Dig"), link("Likes", liked), link("Taste")),
            h.div
              .class("status")
              .children(
                mode !== undefined && [
                  h.i.key("dot"),
                  h.span.key("mode").attr("title", modeText[mode].detail).children(modeText[mode].label),
                ],
              ),
          ),
        ),
        h.main(
          AppRoute.match(route, {
            Dig: () => CratePage(h, { key: "dig" }),
            Likes: () => LikesPage(h, { key: "likes" }),
            Taste: () => TastePage(h, { key: "taste" }),
            NotFound: () =>
              h.section
                .class("empty")
                .children(
                  h.h1("No such page."),
                  h.a.class("outlined").attr("href", AppRoute.Dig.href()).children("Back to digging"),
                ),
          }),
        ),
      );
    },
  })
  .pipe(Component.provide([CrateQuery.layer, HistoryQuery.layer]));

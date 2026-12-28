import { Release, type Video } from "@picky/contracts";
import { Schema } from "effect";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { icon } from "../ui/icon.ts";
import { PLAYER_ORIGIN, WatchForFailure } from "../ui/player.ts";

export const WatchButton = Html.ref("WatchButton", "button");

const youtubeSearch = ({ artist, title }: Release) =>
  `https://www.youtube.com/results?search_query=${encodeURIComponent(`${artist} ${title}`)}`;

const length = ({ seconds }: Video) =>
  seconds === null ? "" : `${Math.floor(seconds / 60)}:${`${seconds % 60}`.padStart(2, "0")} · `;

const outside = { target: "_blank", rel: "noopener noreferrer" };

/** Where to hear a record and where to read about it. Nothing plays until it is asked for. */
export const listenLinks = <M>(
  h: Html.H<M>,
  options: { readonly release: Release; readonly playing: boolean; readonly onOpen: M; readonly onClose: M },
) => {
  const { onClose, onOpen, playing, release } = options;
  if (release.source._tag === "Fixture") {
    return h.div.class("listen").children(h.span("An invented record, so there is nothing to hear."));
  }
  return h.div.class("listen").children(
    release.videos.length > 0
      ? h.button
          .key("watch")
          .ref(WatchButton)
          .attrs({
            type: "button",
            "aria-expanded": `${playing}`,
            title: "Community video from Discogs. The recording may differ from this pressing.",
          })
          .on("click", playing ? onClose : onOpen)
          .children(icon(h, "watch"), playing ? "Show sleeve" : "Watch here")
      : h.a
          .key("search")
          .attrs({ href: youtubeSearch(release), ...outside })
          .children(icon(h, "watch"), "Search YouTube ↗"),
    h.a
      .key("discogs")
      .attrs({ href: `https://www.discogs.com/release/${release.source.releaseId}`, ...outside })
      .children("Discogs ↗"),
  );
};

const VideoPanelMessage = UiSchema.TaggedEnum({
  PickedVideo: { index: Schema.Int },
  FailedVideo: { youtubeId: Schema.String },
  ClickedClose: {},
});

export const VideoPanelEvents = UiSchema.TaggedEnum({ Closed: {} });

const VideoSelect = Html.ref("VideoSelect", "select");

/**
 * The player, with every video people linked to the record. One that will not
 * play here is skipped, because old links go dead and nobody wants to hunt.
 */
export const VideoPanel = Html.component({
  name: "VideoPanel",
  props: Schema.Struct({ release: Release }),
  model: Schema.Struct({ index: Schema.Int, failed: Schema.Array(Schema.String) }),
  message: VideoPanelMessage,
  events: VideoPanelEvents,
}).make({
  init: ($) => $.set({ index: 0, failed: [] }).run(HtmlCommand.focus(VideoSelect, () => Component.noop)),
  update: {
    PickedVideo: ($, { index }) => $.evolve({ index }),
    FailedVideo: ($, { youtubeId }) => {
      const failed = [...$.model.failed, youtubeId];
      const { videos } = $.props.release;
      const next = videos.findIndex((video) => !failed.includes(video.youtubeId));
      // A late report about a video the listener already left changes nothing on screen.
      const isShown = videos[$.model.index]?.youtubeId === youtubeId;
      return $.evolve({ failed, index: isShown && next !== -1 ? next : $.model.index });
    },
    ClickedClose: ($) => $.emit(VideoPanelEvents.Closed()),
  },
  view: (h, { failed, index }) => {
    const { release } = h.props;
    const { videos } = release;
    const video = videos[index];
    if (video === undefined) return h.p("There is no video for this record.");
    const allFailed = videos.every(({ youtubeId }) => failed.includes(youtubeId));
    return h.section
      .class("video-panel")
      .attr("aria-label", `Videos for ${release.title}`)
      .children(
        h.div.class("video-menu").children(
          h.select
            .ref(VideoSelect)
            .attrs({ "aria-label": `Choose a video for ${release.title}`, title: video.title })
            .value(`${index}`)
            .on("change", ({ value }) => VideoPanelMessage.PickedVideo({ index: Number(value) }))
            .children(
              videos.map((choice, position) =>
                h.option
                  .key(`${position}`)
                  .attr("value", `${position}`)
                  .children(
                    `${position + 1} / ${videos.length} · ${length(choice)}${choice.title}${
                      failed.includes(choice.youtubeId) ? " (does not play here)" : ""
                    }`,
                  ),
              ),
            ),
          videos.length > 1 &&
            h.button
              .class("outlined")
              .attrs({ type: "button", "aria-label": "Try the next video" })
              .on("click", VideoPanelMessage.PickedVideo({ index: (index + 1) % videos.length }))
              .children("Next →"),
        ),
        h.iframe
          .key(video.youtubeId)
          .attrs({
            src: `${PLAYER_ORIGIN}/embed/${video.youtubeId}?playsinline=1&autoplay=1&enablejsapi=1`,
            title: video.title,
            // YouTube refuses to play without knowing which site embeds it.
            referrerpolicy: "strict-origin-when-cross-origin",
            allow: "autoplay; encrypted-media; picture-in-picture; fullscreen",
          })
          .onMount(
            WatchForFailure({ youtubeId: video.youtubeId }).pipe(
              Mount.map(({ youtubeId }) => VideoPanelMessage.FailedVideo({ youtubeId })),
            ),
          ),
        failed.length > 0 &&
          h.p
            .class("video-note")
            .attr("role", "status")
            .children(
              allFailed
                ? "None of these play here. YouTube itself may still have them."
                : "Skipped a video that does not play here.",
            ),
        h.div
          .class("video-bar")
          .children(
            h.button
              .attr("type", "button")
              .on("click", VideoPanelMessage.ClickedClose())
              .children("← Sleeve"),
            (videos.length === 1 || allFailed) &&
              h.a.attrs({ href: youtubeSearch(release), ...outside }).children("Search YouTube ↗"),
            h.a
              .attrs({ href: `https://www.youtube.com/watch?v=${video.youtubeId}`, ...outside })
              .children("Open on YouTube ↗"),
          ),
      );
  },
});

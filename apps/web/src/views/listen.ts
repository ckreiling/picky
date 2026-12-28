import { Release, shortName, type Video } from "@picky/contracts";
import { Schema } from "effect";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { icon } from "../ui/icon.ts";
import { InView } from "../ui/in-view.ts";
import { PlayerState, playerUrl, WatchPlayer } from "../ui/player.ts";

export const WatchButton = Html.ref("WatchButton", "button");

/** One spelling of each name finds more than all of them at once. */
const youtubeSearch = ({ artist, title }: Release) =>
  `https://www.youtube.com/results?search_query=${encodeURIComponent(`${shortName(artist)} ${shortName(title)}`)}`;

const length = ({ seconds }: Video) =>
  seconds === null ? "" : `${Math.floor(seconds / 60)}:${`${seconds % 60}`.padStart(2, "0")} · `;

const outside = { target: "_blank", rel: "noopener noreferrer" };

/**
 * The way to hear a record, with how many videos there are to choose from.
 * Nothing plays until it is asked for.
 */
export const listenButton = <M>(
  h: Html.H<M>,
  options: { readonly release: Release; readonly playing: boolean; readonly onOpen: M; readonly onClose: M },
) => {
  const { onClose, onOpen, playing, release } = options;
  const { length: count } = release.videos;
  if (release.source._tag === "Fixture") {
    return h.p.key("silent").class("listen-none").children("An invented record: nothing to hear.");
  }
  if (count === 0) {
    return h.a
      .key("search")
      .class("listen outlined")
      .attrs({ href: youtubeSearch(release), ...outside })
      .children(icon(h, "watch"), h.span("Search YouTube ↗"));
  }
  return h.button
    .key("watch")
    .ref(WatchButton)
    .class(playing ? "listen outlined" : "listen outlined ready")
    .attrs({
      type: "button",
      "aria-expanded": `${playing}`,
      title: "Community videos from Discogs. A recording may differ from this pressing.",
    })
    .on("click", playing ? onClose : onOpen)
    .children(
      icon(h, "watch"),
      h.span(playing ? "Show sleeve" : "Listen"),
      " ",
      !playing &&
        h.span
          .class("listen-count")
          .children(`${count}`, h.span.class("listen-unit").children(count === 1 ? " video" : " videos")),
    );
};

/** Where to read about a record. Invented ones are nowhere else. */
export const discogsLink = <M>(h: Html.H<M>, { source }: Release) =>
  source._tag === "Discogs" &&
  h.a
    .key("discogs")
    .class("source")
    .attrs({ href: `https://www.discogs.com/release/${source.releaseId}`, ...outside })
    .children("Discogs ↗");

const VideoPanelMessage = UiSchema.TaggedEnum({
  PickedVideo: { index: Schema.Int },
  ChangedState: { youtubeId: Schema.String, state: PlayerState },
  RequestedRetry: {},
  ClickedClose: {},
});

export const VideoPanelEvents = UiSchema.TaggedEnum({
  Closed: {},
  /** A video that will never play here. Whoever shows the panel remembers it. */
  Failed: { youtubeId: Schema.String },
  /** The listener wants to try them all again. */
  Forgot: {},
});

const VideoSelect = Html.ref("VideoSelect", "select");

/** The next video that may play, looking forward from one and around the end. */
const nextOf = (videos: ReadonlyArray<Video>, from: number, broken: ReadonlyArray<string>) => {
  const order = videos.map((_, step) => (from + step) % videos.length);
  return order.find((index) => !broken.includes(videos[index]?.youtubeId ?? ""));
};

/** What to tell the listener about the player. Nothing while it simply plays. */
const stateText: Record<PlayerState, string> = {
  starting: "Starting the player…",
  waiting: "Press play in the video to start it.",
  playing: "",
  paused: "",
  ended: "That was the last one.",
  failed: "This video does not play here. YouTube itself may still have it.",
  gated:
    "YouTube holds this back here. It may want a sign-in first, which it cannot do inside Picky. Open it on YouTube instead.",
  silent: "The player does not answer. The connection may be slow, or something blocks YouTube here.",
};

const isStuck = (state: PlayerState) => state === "failed" || state === "gated" || state === "silent";

/**
 * The player, with every video people linked to the record. One that is gone
 * is skipped, because old links go dead and nobody wants to hunt. When YouTube
 * holds back two in a row, the rest would be held back too, so it says so.
 */
export const VideoPanel = Html.component({
  name: "VideoPanel",
  props: Schema.Struct({ release: Release, broken: Schema.Array(Schema.String) }),
  model: Schema.Struct({
    index: Schema.Int,
    state: PlayerState,
    /** How many dead videos were passed over to get here. */
    skipped: Schema.Int,
    /** Videos that YouTube held back or that did not answer. Nothing goes back to them by itself. */
    held: Schema.Array(Schema.String),
    /** Whether the last one was held back. One may be private. Two in a row are about the connection. */
    wasHeld: Schema.Boolean,
    /** Videos that played, to their end or not. Once left, nothing goes back to these either. */
    heard: Schema.Array(Schema.String),
    /** Counts the tries, so that a new one loads the player again. */
    attempt: Schema.Int,
  }),
  message: VideoPanelMessage,
  events: VideoPanelEvents,
}).make({
  init: ($) => {
    const { broken, release } = $.props;
    const first = nextOf(release.videos, 0, broken);
    return $.set({
      index: first ?? 0,
      state: first === undefined ? "failed" : "starting",
      skipped: 0,
      held: [],
      wasHeld: false,
      heard: [],
      attempt: 0,
    }).run(HtmlCommand.focus(VideoSelect, () => Component.noop, { preventScroll: true }));
  },
  update: ($, message) => {
    const { broken, release } = $.props;
    const { videos } = release;
    const { attempt, heard, held, index, skipped, state, wasHeld } = $.model;
    return VideoPanelMessage.match(message, {
      PickedVideo: ({ index: picked }) => {
        const left = videos[index]?.youtubeId;
        const others = (ids: ReadonlyArray<string>) => ids.filter((id) => id !== videos[picked]?.youtubeId);
        return $.set({
          index: picked,
          state: "starting",
          skipped: 0,
          held: others(left !== undefined && isStuck(state) ? [...held, left] : held),
          wasHeld: false,
          // One that never got to play is not among these, and may still get its turn.
          heard: others(heard),
          attempt: attempt + 1,
        });
      },
      ChangedState: ({ state: reported, youtubeId }) => {
        // A late report about a video the listener already left changes nothing.
        if (videos[index]?.youtubeId !== youtubeId) return $.model;
        const done = [...broken, ...heard, ...held, youtubeId];
        // A video that played was heard, also when it buffers, stops or fails after that.
        const isHeard = reported === "playing" || reported === "paused" || reported === "ended";
        const heardNow = isHeard && !heard.includes(youtubeId) ? [...heard, youtubeId] : heard;
        if (reported === "ended") {
          const next = nextOf(videos.slice(index + 1), 0, done);
          return next === undefined
            ? $.evolve({ state: reported, heard: heardNow })
            : $.evolve({
                index: index + 1 + next,
                state: "starting",
                skipped: 0,
                wasHeld: false,
                heard: heardNow,
              });
        }
        const next = nextOf(videos, index, done);
        if (reported === "gated") {
          return next === undefined || wasHeld
            ? $.evolve({ state: reported, held: [...held, youtubeId] })
            : $.evolve({ index: next, state: "starting", held: [...held, youtubeId], wasHeld: true });
        }
        if (reported !== "failed") return $.evolve({ state: reported, heard: heardNow });
        return $.evolve(
          next === undefined
            ? { state: reported }
            : { index: next, state: "starting", skipped: skipped + 1, wasHeld: false },
        ).emit(VideoPanelEvents.Failed({ youtubeId }));
      },
      RequestedRetry: () =>
        $.set({
          index,
          state: "starting",
          skipped: 0,
          held: [],
          wasHeld: false,
          heard,
          attempt: attempt + 1,
        }).emit(VideoPanelEvents.Forgot()),
      ClickedClose: () => $.emit(VideoPanelEvents.Closed()),
    });
  },
  view: (h, { attempt, index, skipped, state }) => {
    const { broken, release } = h.props;
    const { videos } = release;
    const video = videos[index];
    if (video === undefined) return h.p("There is no video for this record.");
    const isDead = state === "failed";
    const allFailed = isDead && videos.every((other) => other === video || broken.includes(other.youtubeId));
    const passedOver =
      skipped === 0 || isDead
        ? ""
        : `Skipped ${skipped === 1 ? "a video" : `${skipped} videos`} that ${skipped === 1 ? "does" : "do"} not play here. `;
    const said =
      allFailed && videos.length > 1
        ? "None of these play here. YouTube itself may still have them."
        : `${passedOver}${stateText[state]}`.trim();
    const watchUrl = `https://www.youtube.com/watch?v=${video.youtubeId}`;
    return h.section
      .class("video-panel")
      .attr("aria-label", `Videos for ${release.title}`)
      .onMount(InView({}).pipe(Mount.map(() => Component.noop)))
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
                      broken.includes(choice.youtubeId) ? " (does not play here)" : ""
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
          .key(`${video.youtubeId}/${attempt}`)
          .attrs({
            src: playerUrl(video.youtubeId),
            title: video.title,
            // YouTube refuses to play without knowing which site embeds it.
            referrerpolicy: "strict-origin-when-cross-origin",
            allow: "autoplay; encrypted-media; picture-in-picture; fullscreen",
          })
          .onMount(
            WatchPlayer({ youtubeId: video.youtubeId }).pipe(
              Mount.map((report) => VideoPanelMessage.ChangedState(report)),
            ),
          ),
        h.div.class(isStuck(state) ? "video-note stuck" : "video-note").children(
          h.p.attr("role", "status").children(said),
          isStuck(state) &&
            h.div.class("video-ways").children(
              h.a
                .key("open")
                .class("outlined primary")
                .attrs({ href: watchUrl, ...outside })
                .children("Open on YouTube ↗"),
              h.button
                .key("retry")
                .class("outlined")
                .attr("type", "button")
                .on("click", VideoPanelMessage.RequestedRetry())
                .children("Try again"),
            ),
        ),
        h.div
          .class("video-bar")
          .children(
            h.button
              .attr("type", "button")
              .on("click", VideoPanelMessage.ClickedClose())
              .children("← Sleeve"),
            h.a.attrs({ href: youtubeSearch(release), ...outside }).children("Search YouTube ↗"),
            !isStuck(state) && h.a.attrs({ href: watchUrl, ...outside }).children("Open on YouTube ↗"),
          ),
      );
  },
});

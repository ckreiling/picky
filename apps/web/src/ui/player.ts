import { Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

export const PLAYER_ORIGIN = "https://www.youtube-nocookie.com";

const PlayerNews = Schema.fromJsonString(Schema.Struct({ event: Schema.String }));
const isError = (data: unknown) =>
  Schema.decodeUnknownOption(PlayerNews)(data).pipe(
    (news) => news._tag === "Some" && news.value.event === "onError",
  );

/**
 * Reports a video that will not play here: taken down, private, or not allowed
 * outside YouTube. This is the message protocol of YouTube's own player script,
 * without loading that script into the page.
 */
export const WatchForFailure = Mount.makeStream(
  "WatchForFailure",
  { args: { youtubeId: Schema.String } },
  (frame: HTMLIFrameElement, { youtubeId }) =>
    Stream.callback<{ readonly youtubeId: string }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const tell = (message: object) =>
            frame.contentWindow?.postMessage(
              JSON.stringify({ ...message, id: youtubeId, channel: "widget" }),
              PLAYER_ORIGIN,
            );
          const onLoad = () => {
            tell({ event: "listening" });
            tell({ event: "command", func: "addEventListener", args: ["onError"] });
          };
          const onMessage = ({ data, origin, source }: MessageEvent<unknown>) => {
            if (origin !== PLAYER_ORIGIN || source !== frame.contentWindow || !isError(data)) return;
            Queue.offerUnsafe(queue, { youtubeId });
          };
          frame.addEventListener("load", onLoad);
          window.addEventListener("message", onMessage);
          return () => {
            frame.removeEventListener("load", onLoad);
            window.removeEventListener("message", onMessage);
          };
        }),
        (stop) => Effect.sync(stop),
      ),
    ),
);

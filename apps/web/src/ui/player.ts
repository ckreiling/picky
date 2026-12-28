import {
  Deferred,
  Duration,
  Effect,
  Fiber,
  FiberHandle,
  Option,
  Queue,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { Mount } from "effect/ui";

const PLAYER_ORIGIN = "https://www.youtube-nocookie.com";

/** The address of the player for one video. It is told which page may talk to it. */
export const playerUrl = (youtubeId: string) => {
  const page = globalThis.location?.origin;
  const query = new URLSearchParams({ playsinline: "1", autoplay: "1", enablejsapi: "1", rel: "0" });
  if (page !== undefined && page !== "null") query.set("origin", page);
  return `${PLAYER_ORIGIN}/embed/${youtubeId}?${query}`;
};

/**
 * What a player is doing. `failed` is for good: the video is gone, private or
 * not allowed outside YouTube. `gated` is about the listener's connection, not
 * about the video: YouTube wants a sign-in first, which it cannot ask for here.
 */
export const PlayerState = Schema.Literals([
  "starting",
  "waiting",
  "playing",
  "paused",
  "ended",
  "failed",
  "gated",
  "silent",
]);
export type PlayerState = typeof PlayerState.Type;

const PlayerNews = Schema.fromJsonString(
  Schema.Struct({
    event: Schema.String,
    info: Schema.optionalKey(Schema.Unknown),
  }),
);
const PlayerInfo = Schema.Struct({
  playerState: Schema.optionalKey(Schema.Finite),
  videoData: Schema.optionalKey(Schema.Struct({ errorCode: Schema.optionalKey(Schema.Unknown) })),
});
const readNews = Schema.decodeUnknownOption(PlayerNews);
const readInfo = Schema.decodeUnknownOption(PlayerInfo);

/** YouTube's numbers for what a player does. */
const states = new Map<number, PlayerState>([
  [-1, "waiting"],
  [0, "ended"],
  [1, "playing"],
  [2, "paused"],
  [3, "starting"],
  [5, "waiting"],
]);

export interface PlayerReport {
  /** What this message says about the player, if anything. */
  readonly state: PlayerState | undefined;
  /** Why the player shows an error instead of the video, if it does. */
  readonly refusal: "failed" | "gated" | undefined;
}

/** What the player calls an error that a sign-in would solve. It reports the same number as for a blocked video. */
const NEEDS_SIGN_IN = "auth";

/** Reads one message in the protocol of YouTube's own player script, or `undefined` for anything else. */
export const readReport = (data: unknown): PlayerReport | undefined => {
  const news = Option.getOrUndefined(readNews(data));
  if (news === undefined) return undefined;
  if (news.event === "onError") return { state: undefined, refusal: "failed" };
  if (news.event === "onStateChange" && typeof news.info === "number") {
    return { state: states.get(news.info), refusal: undefined };
  }
  const info = Option.getOrUndefined(readInfo(news.info));
  const code = info?.videoData?.errorCode;
  return {
    state: info?.playerState === undefined ? undefined : states.get(info.playerState),
    refusal: code === NEEDS_SIGN_IN ? "gated" : code ? "failed" : undefined,
  };
};

/** How often to say hello until the player answers. It misses what comes before it is ready. */
const HELLO_EVERY = Duration.millis(400);
/** The reason for an error can come just after the error itself. */
const VERDICT = Duration.millis(400);
/** A player that has not said a word by then is blocked, or the network is down. */
const SILENCE = Duration.seconds(12);

/** Everything the player of this frame says, and when the frame is ready to be spoken to. */
const listenTo = (frame: HTMLIFrameElement) =>
  Effect.gen(function* () {
    const loaded = yield* Deferred.make<void>();
    const reports = yield* Queue.unbounded<PlayerReport>();
    const onLoad = () => void Deferred.doneUnsafe(loaded, Effect.void);
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const onMessage = ({ data, origin, source }: MessageEvent<unknown>) => {
          if (origin !== PLAYER_ORIGIN || source !== frame.contentWindow) return;
          const report = readReport(data);
          if (report !== undefined) Queue.offerUnsafe(reports, report);
        };
        frame.addEventListener("load", onLoad);
        window.addEventListener("message", onMessage);
        return () => {
          frame.removeEventListener("load", onLoad);
          window.removeEventListener("message", onMessage);
        };
      }),
      (stop) => Effect.sync(stop),
    );
    return { loaded: Deferred.await(loaded), reports };
  });

/**
 * Reports what the player of a video is doing. This speaks the message
 * protocol of YouTube's own player script, without loading that script.
 */
export const WatchPlayer = Mount.makeStream(
  "WatchPlayer",
  { args: { youtubeId: Schema.String } },
  (frame: HTMLIFrameElement, { youtubeId }) =>
    Stream.callback<{ readonly youtubeId: string; readonly state: PlayerState }>((queue) =>
      Effect.gen(function* () {
        const { loaded, reports } = yield* listenTo(frame);
        const verdict = yield* FiberHandle.make();
        let last: PlayerState | undefined;
        const say = (state: PlayerState) =>
          Effect.suspend(() => {
            if (state === last) return Effect.void;
            last = state;
            return Queue.offer(queue, { youtubeId, state });
          });
        const tell = (message: object) =>
          Effect.sync(() =>
            frame.contentWindow?.postMessage(
              JSON.stringify({ ...message, id: youtubeId, channel: "widget" }),
              PLAYER_ORIGIN,
            ),
          );

        const hello = yield* loaded.pipe(
          Effect.andThen(Effect.repeat(tell({ event: "listening" }), Schedule.spaced(HELLO_EVERY))),
          Effect.forkScoped,
        );
        const silence = yield* Effect.sleep(SILENCE).pipe(Effect.andThen(say("silent")), Effect.forkScoped);
        let isRefused = false;
        const handle = Effect.fnUntraced(function* ({ refusal, state }: PlayerReport) {
          if (refusal === "gated") {
            isRefused = true;
            yield* FiberHandle.clear(verdict);
            return yield* say("gated");
          }
          if (refusal === "failed" && !isRefused) {
            isRefused = true;
            yield* FiberHandle.run(verdict, Effect.sleep(VERDICT).pipe(Effect.andThen(say("failed"))));
          }
          // A player that shows an error also says that it is waiting, which is not news then.
          if (!isRefused) yield* say(state ?? last ?? "starting");
        });

        const first = yield* Queue.take(reports);
        yield* Fiber.interruptAll([hello, silence]);
        for (const event of ["onError", "onStateChange"]) {
          yield* tell({ event: "command", func: "addEventListener", args: [event] });
        }
        yield* handle(first);
        return yield* Queue.take(reports).pipe(Effect.flatMap(handle), Effect.forever);
      }),
    ),
);

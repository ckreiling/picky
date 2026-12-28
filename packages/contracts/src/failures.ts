import { Schema } from "effect";

import { AlbumKey, ReleaseId, VoteId } from "./records.ts";

// Failures cross the network and reach the model, so they carry only fields
// that are safe to show: never a URL, a connection id, SQL or an upstream body.

export class StorageFailed extends Schema.TaggedError<StorageFailed, { readonly brand: unique symbol }>()(
  "StorageFailed",
  { operation: Schema.String },
  { httpApiStatus: 500 },
) {
  override get message() {
    return `Picky could not ${this.operation}. The service log has the cause.`;
  }
}

export class SleeveNotCurrent extends Schema.TaggedError<
  SleeveNotCurrent,
  { readonly brand: unique symbol }
>()("SleeveNotCurrent", { albumKey: AlbumKey }, { httpApiStatus: 409 }) {
  override get message() {
    return "That record is no longer the one on top of the crate.";
  }
}

export class SleeveGone extends Schema.TaggedError<SleeveGone, { readonly brand: unique symbol }>()(
  "SleeveGone",
  { albumKey: AlbumKey },
  { httpApiStatus: 409 },
) {
  override get message() {
    return "That record is no longer waiting. Choose another one.";
  }
}

export class DirectionReplaced extends Schema.TaggedError<
  DirectionReplaced,
  { readonly brand: unique symbol }
>()("DirectionReplaced", { text: Schema.String }, { httpApiStatus: 409 }) {
  override get message() {
    return `You asked for “${this.text}” since then, so nothing was cleared.`;
  }
}

export class VoteNotLatest extends Schema.TaggedError<VoteNotLatest, { readonly brand: unique symbol }>()(
  "VoteNotLatest",
  { voteId: VoteId },
  { httpApiStatus: 409 },
) {
  override get message() {
    return "Only the latest vote can be undone.";
  }
}

export class ReleaseNotFound extends Schema.TaggedError<ReleaseNotFound, { readonly brand: unique symbol }>()(
  "ReleaseNotFound",
  { releaseId: ReleaseId },
  { httpApiStatus: 404 },
) {
  override get message() {
    return `No release has the id ${this.releaseId}.`;
  }
}

export class CollectionUnreadable extends Schema.TaggedError<
  CollectionUnreadable,
  { readonly brand: unique symbol }
>()("CollectionUnreadable", {}, { httpApiStatus: 422 }) {
  override get message() {
    return "That file could not be read. It has to be a complete Discogs collection export, with the columns release_id, Artist and Title.";
  }
}

export const UnavailableReason = Schema.Literals([
  "gateway-unreachable",
  "connector-missing",
  "connector-restricted",
  "not-configured",
  "model-missing",
  "rejected",
  "rate-limited",
  "timeout",
  "upstream-failed",
  "invalid-response",
]);
export type UnavailableReason = typeof UnavailableReason.Type;

const unavailableText: Record<UnavailableReason, string> = {
  "gateway-unreachable": "the Sprite connector gateway did not answer",
  "connector-missing": "no connector for it is set up for this Sprite",
  "connector-restricted": "this Sprite is not allowed to use its connector",
  "not-configured": "it needs a setting that is not set; run `picky doctor`",
  "model-missing": "it does not list the model Picky uses",
  rejected: "the provider rejected the request",
  "rate-limited": "the provider is rate limiting requests",
  timeout: "it did not answer in time",
  "upstream-failed": "the provider failed",
  "invalid-response": "its answer did not have the expected shape",
};

export const Upstream = Schema.Literals(["Discogs", "Pinecone", "OpenCode Console", "OpenCode Go"]);
export type Upstream = typeof Upstream.Type;

export class UpstreamUnavailable extends Schema.TaggedError<
  UpstreamUnavailable,
  { readonly brand: unique symbol }
>()("UpstreamUnavailable", { upstream: Upstream, reason: UnavailableReason }, { httpApiStatus: 503 }) {
  override get message() {
    return `${this.upstream} is unavailable: ${unavailableText[this.reason]}.`;
  }
}

export class InferenceDisabled extends Schema.TaggedError<
  InferenceDisabled,
  { readonly brand: unique symbol }
>()("InferenceDisabled", {}, { httpApiStatus: 403 }) {
  override get message() {
    return "Paid inference is off. Start the service with --allow-paid-inference to use the live agent.";
  }
}

export class AgentBusy extends Schema.TaggedError<AgentBusy, { readonly brand: unique symbol }>()(
  "AgentBusy",
  {},
  { httpApiStatus: 409 },
) {
  override get message() {
    return "The agent is still working on an earlier request.";
  }
}

export class AgentFailed extends Schema.TaggedError<AgentFailed, { readonly brand: unique symbol }>()(
  "AgentFailed",
  {
    reason: Schema.Literals([
      "timeout",
      "model-error",
      "turn-limit",
      "empty-answer",
      "interrupted",
      "storage",
    ]),
  },
  { httpApiStatus: 502 },
) {
  override get message() {
    return `The agent did not finish (${this.reason}).`;
  }
}

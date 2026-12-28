import { Schema } from "effect";

import { defineContract } from "./contract.ts";
import {
  AgentBusy,
  AgentFailed,
  InferenceDisabled,
  ReleaseNotFound,
  SleeveNotCurrent,
  StorageFailed,
  UpstreamUnavailable,
  VoteNotLatest,
} from "./failures.ts";
import { AlbumKey, Crate, Mode, Release, ReleaseId, Verdict, Vote, VoteHistory, VoteId } from "./records.ts";

export const openCrate = defineContract("openCrate", {
  description: "Show the next unreviewed record in the crate and how many are left.",
  readOnly: true,
  surfaces: ["agent", "cli", "http", "rpc"],
  input: Schema.Struct({}),
  output: Crate,
  failure: StorageFailed,
});

export const SearchLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }));

export const searchCatalog = defineContract("searchCatalog", {
  description:
    "Search the vinyl catalog by description. Matches metadata such as artist, style, label and country, never the sound.",
  readOnly: true,
  surfaces: ["agent", "cli", "rpc"],
  input: Schema.Struct({
    query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300)).annotate({
      description: "What to look for, in plain words",
    }),
    limit: Schema.optionalKey(
      SearchLimit.annotate({
        description: "How many releases to return, from 1 to 20. The default is 5",
      }),
    ),
  }),
  output: Schema.Struct({ mode: Mode, releases: Schema.Array(Release) }),
  failure: UpstreamUnavailable,
});

export const lookUpRelease = defineContract("lookUpRelease", {
  description: "Look up one public release by its id.",
  readOnly: true,
  surfaces: ["agent", "cli", "rpc"],
  input: Schema.Struct({
    releaseId: ReleaseId.annotate({ description: "The release id" }),
  }),
  output: Release,
  failure: Schema.Union([ReleaseNotFound, UpstreamUnavailable]),
});

// Votes are the listener's own. Only the browser gets them: not the agent, and
// not a command or route that a script could call by accident.

export const castVote = defineContract("castVote", {
  description: "Like or pass the current record. Repeating the same vote changes nothing.",
  readOnly: false,
  surfaces: ["rpc"],
  input: Schema.Struct({ albumKey: AlbumKey, verdict: Verdict }),
  output: Vote,
  failure: Schema.Union([SleeveNotCurrent, StorageFailed]),
});

export const undoVote = defineContract("undoVote", {
  description: "Take back the latest vote and put its record back on top of the crate.",
  readOnly: false,
  surfaces: ["rpc"],
  input: Schema.Struct({ voteId: VoteId }),
  output: Schema.Struct({ albumKey: AlbumKey }),
  failure: Schema.Union([VoteNotLatest, StorageFailed]),
});

export const voteHistory = defineContract("voteHistory", {
  description: "Count likes and passes, and list the latest votes.",
  readOnly: true,
  surfaces: ["rpc"],
  input: Schema.Struct({}),
  output: VoteHistory,
  failure: StorageFailed,
});

export const askAgent = defineContract("askAgent", {
  description: "Send one message to Picky's agent and wait for its answer.",
  readOnly: false,
  surfaces: ["cli", "rpc"],
  input: Schema.Struct({
    message: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
    /** Sending the same id again returns the first answer instead of paying twice. */
    requestId: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(64)),
  }),
  output: Schema.Struct({
    mode: Mode,
    model: Schema.String,
    answer: Schema.String,
    /** Tokens times list price. The provider's bill is the authority. */
    estimatedCostUsd: Schema.Finite,
  }),
  failure: Schema.Union([InferenceDisabled, AgentBusy, AgentFailed, UpstreamUnavailable]),
});

export const Inference = Schema.Literals(["scripted", "disabled", "paid"]);
export type Inference = typeof Inference.Type;

export const serviceStatus = defineContract("serviceStatus", {
  description: "Report the running service's version, mode, storage and agent.",
  readOnly: true,
  surfaces: ["cli", "http", "rpc"],
  input: Schema.Struct({}),
  output: Schema.Struct({
    service: Schema.Literal("picky"),
    version: Schema.String,
    mode: Mode,
    startedAt: Schema.DateTimeUtcFromString,
    schemaVersion: Schema.Int,
    agent: Schema.Struct({ model: Schema.String, inference: Inference }),
  }),
  failure: StorageFailed,
});

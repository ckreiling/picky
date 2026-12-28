import { Schema } from "effect";

import { defineContract } from "./contract.ts";
import {
  AgentBusy,
  AgentFailed,
  CollectionUnreadable,
  InferenceDisabled,
  ReleaseNotFound,
  DirectionReplaced,
  SleeveGone,
  SleeveNotCurrent,
  StorageFailed,
  UpstreamUnavailable,
  VoteNotLatest,
} from "./failures.ts";
import {
  AlbumKey,
  Crate,
  CRATE_VOTES,
  DigReport,
  Direction,
  DirectionScope,
  DirectionText,
  Like,
  Mode,
  Release,
  ReleaseId,
  Stance,
  Taste,
  ThreadRef,
  Verdict,
  Vote,
  VoteHistory,
  VoteId,
} from "./records.ts";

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
  output: Schema.Struct({
    mode: Mode,
    releases: Schema.Array(Release),
    /** Whether they were found by meaning, or only by the words and facts in Discogs. */
    byMeaning: Schema.Boolean,
  }),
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

export const setAside = defineContract("setAside", {
  description:
    "Put the current record at the back of the crate without judging it, and go to the next one or to a given one.",
  readOnly: false,
  surfaces: ["rpc"],
  input: Schema.Struct({
    albumKey: AlbumKey,
    /** The waiting record to bring up. When it no longer waits, nothing changes. */
    next: Schema.optionalKey(AlbumKey),
  }),
  output: Schema.Struct({ albumKey: AlbumKey }),
  failure: Schema.Union([SleeveGone, SleeveNotCurrent, StorageFailed]),
});

export const voteHistory = defineContract("voteHistory", {
  description: "Count likes and passes, and list the latest votes.",
  readOnly: true,
  surfaces: ["rpc"],
  input: Schema.Struct({}),
  output: VoteHistory,
  failure: StorageFailed,
});

export const listLikes = defineContract("listLikes", {
  description: "List the liked records, newest first.",
  readOnly: true,
  surfaces: ["cli", "rpc"],
  input: Schema.Struct({}),
  output: Schema.Struct({ mode: Mode, likes: Schema.Array(Like) }),
  failure: StorageFailed,
});

export const readTaste = defineContract("readTaste", {
  description:
    "Read the listener's taste: the threads their likes and passes point at, what they said about each, and the current direction.",
  readOnly: true,
  surfaces: ["agent", "cli", "rpc"],
  input: Schema.Struct({}),
  output: Taste,
  failure: StorageFailed,
});

// Taste, like votes, is the listener's to set. The agent only reads it.

export const setThread = defineContract("setThread", {
  description: "Ask for more or less of one thread, explore around it, pause it, or leave it to the votes.",
  readOnly: false,
  surfaces: ["rpc"],
  input: Schema.Struct({ thread: ThreadRef, stance: Stance }),
  output: Schema.Struct({
    thread: ThreadRef,
    stance: Stance,
    /** What it was until then, to go back to. */
    before: Stance,
  }),
  failure: StorageFailed,
});

export const steerDig = defineContract("steerDig", {
  description: "Say in plain words where to look next. An empty direction clears the current one.",
  readOnly: false,
  surfaces: ["cli", "rpc"],
  input: Schema.Struct({
    text: Schema.NullOr(DirectionText),
    scope: DirectionScope,
    /** Puts an earlier direction back with the votes it had left. */
    votesLeft: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: CRATE_VOTES }))),
    /** The direction that the listener saw and wants gone, or `null` for none. When it is another one by now, that stays. */
    replaces: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  output: Schema.Struct({
    direction: Schema.NullOr(Direction),
    /** What it was until then, to go back to. */
    before: Schema.NullOr(Direction),
  }),
  failure: Schema.Union([DirectionReplaced, StorageFailed]),
});

export const digNow = defineContract("digNow", {
  description: "Look for new records. Does nothing when the crate is full enough, unless forced.",
  readOnly: false,
  surfaces: ["cli", "rpc"],
  input: Schema.Struct({
    force: Schema.Boolean,
    /** Return when the dig is done, instead of at once. */
    wait: Schema.Boolean,
  }),
  output: Schema.Struct({ remaining: Schema.Int, report: Schema.NullOr(DigReport) }),
  failure: StorageFailed,
});

export const suggestRecord = defineContract("suggestRecord", {
  description:
    "Put one release in the crate for the listener to judge. Refuses records they already saw, own or paused, and what is not an album on vinyl. The note must only say what tools returned.",
  readOnly: false,
  surfaces: ["agent"],
  input: Schema.Struct({
    releaseId: ReleaseId.annotate({ description: "The release id, from a search" }),
    note: Schema.String.check(Schema.isMinLength(10), Schema.isMaxLength(400)).annotate({
      description: "Why this record, in one or two plain sentences",
    }),
  }),
  output: Schema.Struct({ added: Schema.Boolean, title: Schema.String }),
  failure: Schema.Union([ReleaseNotFound, StorageFailed, UpstreamUnavailable]),
});

export const importCollection = defineContract("importCollection", {
  description: "Read a Discogs collection export (CSV), so Picky skips what the listener owns.",
  readOnly: false,
  surfaces: ["cli", "rpc"],
  input: Schema.Struct({
    csv: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(12_000_000)),
  }),
  output: Schema.Struct({ owned: Schema.Int, skippedRows: Schema.Int }),
  failure: Schema.Union([CollectionUnreadable, StorageFailed]),
});

export const forgetCollection = defineContract("forgetCollection", {
  description: "Forget every record the listener said they own.",
  readOnly: false,
  surfaces: ["cli", "rpc"],
  input: Schema.Struct({}),
  output: Schema.Struct({ forgotten: Schema.Int }),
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

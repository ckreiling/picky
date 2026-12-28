import type {
  AgentBusy,
  AgentFailed,
  AlbumKey,
  DigReport,
  DigStatus,
  DirectionScope,
  EarlierDirection,
  Inference,
  InferenceDisabled,
  Like,
  Mode,
  Reading,
  Release,
  ReleaseId,
  ReleaseNotFound,
  Sleeve,
  SleeveGone,
  SleeveNotCurrent,
  Stance,
  StorageFailed,
  ThreadRef,
  UpstreamUnavailable,
  Verdict,
  Vote,
  VoteHistory,
  VoteId,
  VoteNotLatest,
} from "@picky/contracts";
import { Context, type DateTime, type Effect, type Latch } from "effect";

import type { Dated, Rewritten } from "./crate-order.ts";
import type { CatalogQuery, Origin } from "./plan.ts";
import type { Listener, OwnedRecord } from "./taste.ts";

/** A record to put in the crate, and how it was found. */
export interface Pick {
  readonly sleeve: Sleeve;
  readonly origin: Origin;
}

/** The crate queue and its votes. One process owns the database behind it. */
export class CrateStore extends Context.Service<
  CrateStore,
  {
    readonly schemaVersion: number;
    readonly current: Effect.Effect<
      {
        readonly sleeve: Sleeve | null;
        readonly remaining: number;
        readonly total: number;
      },
      StorageFailed
    >;
    /** Adds albums that are not in the crate and returns the new ones. One taken out may come back. */
    stock(picks: ReadonlyArray<Pick>): Effect.Effect<ReadonlyArray<AlbumKey>, StorageFailed>;
    /**
     * Puts the records after the current one in this order, takes some out and
     * replaces notes. The current one, and any that has a vote, stay where they are.
     */
    arrange(
      order: ReadonlyArray<AlbumKey>,
      remove: ReadonlyArray<AlbumKey>,
      notes: ReadonlyArray<Rewritten>,
    ): Effect.Effect<void, StorageFailed>;
    /** The liked records whose notes an older version wrote, as they were when they were still waiting. */
    readonly dated: Effect.Effect<ReadonlyArray<Dated>, StorageFailed>;
    /** Replaces the notes of liked records. After this they are up to date. */
    correct(notes: ReadonlyArray<Rewritten>): Effect.Effect<void, StorageFailed>;
    /** Puts the current record behind all others, without a vote. `next` comes up, and nothing changes without it. */
    setAside(
      albumKey: AlbumKey,
      next?: AlbumKey,
    ): Effect.Effect<{ readonly albumKey: AlbumKey }, SleeveGone | SleeveNotCurrent | StorageFailed>;
    castVote(albumKey: AlbumKey, verdict: Verdict): Effect.Effect<Vote, SleeveNotCurrent | StorageFailed>;
    /** Also takes out the waiting records whose note relies on this vote. Undoing twice changes nothing. */
    undoVote(voteId: VoteId): Effect.Effect<{ readonly albumKey: AlbumKey }, VoteNotLatest | StorageFailed>;
    readonly history: Effect.Effect<VoteHistory, StorageFailed>;
    readonly likes: Effect.Effect<ReadonlyArray<Like>, StorageFailed>;
  }
>()("@picky/core/CrateStore") {}

/** What the listener told Picky, apart from their votes. It never leaves this machine. */
export class ListenerStore extends Context.Service<
  ListenerStore,
  {
    /** Everything known about the listener at this moment. */
    readonly listener: Effect.Effect<Listener, StorageFailed>;
    setStance(thread: ThreadRef, stance: Stance): Effect.Effect<void, StorageFailed>;
    /** Replaces the current direction. `null` clears it. */
    steer(
      direction: {
        readonly text: string;
        readonly scope: DirectionScope;
        readonly reading: Reading;
        /** The votes it has left, when it is an earlier one coming back. */
        readonly votesLeft?: number;
      } | null,
    ): Effect.Effect<void, StorageFailed>;
    /** What the listener steered with so far, newest first, each text once. The current one is among them. */
    readonly earlierDirections: Effect.Effect<ReadonlyArray<EarlierDirection>, StorageFailed>;
    /** Replaces all owned records at once and returns how many there were before. */
    replaceOwned(records: ReadonlyArray<OwnedRecord>): Effect.Effect<number, StorageFailed>;
    logDig(report: DigReport): Effect.Effect<void, StorageFailed>;
    readonly lastDig: Effect.Effect<DigReport | null, StorageFailed>;
  }
>()("@picky/core/ListenerStore") {}

/** Fills the crate. One dig runs at a time. */
export class Digger extends Context.Service<
  Digger,
  {
    readonly status: Effect.Effect<DigStatus, StorageFailed>;
    /** Asks for a dig in the background if the crate runs low, or has nothing yet that follows a like. */
    readonly topUp: Effect.Effect<void>;
    /**
     * Moves the crate on, by a vote or by setting a record aside. Then sorts
     * what waits and tops up. Nothing changes the crate in between.
     */
    follow<A, E>(vote: Effect.Effect<A, E>): Effect.Effect<A, E>;
    /**
     * Makes a change that can turn a pick into a wrong one, such as an undo or
     * a pause. A dig that was planned before it adds nothing more. Then sorts
     * the crate, and digs in the background: always, or if the crate runs low.
     */
    retune<A, E>(
      change: Effect.Effect<A, E>,
      dig: "always" | "if-low",
      /** Whether the record in front now is the one the listener was reading. */
      front?: "read" | "unread",
    ): Effect.Effect<A, E | StorageFailed>;
    /** Starts a dig in the background now, however full the crate is. */
    readonly start: Effect.Effect<void>;
    /** Digs now and waits for the end. `null` means the crate was full enough. */
    dig(force: boolean): Effect.Effect<DigReport | null, StorageFailed>;
    /** Puts one release in the crate with someone else's note, unless it is known, unwanted or not vinyl. */
    place(
      releaseId: ReleaseId,
      note: string,
    ): Effect.Effect<
      { readonly added: boolean; readonly title: string },
      ReleaseNotFound | StorageFailed | UpstreamUnavailable
    >;
  }
>()("@picky/core/Digger") {}

/** What a search found, and how. */
export interface Finds {
  readonly releases: ReadonlyArray<Release>;
  readonly byMeaning: boolean;
  /** Why a search by meaning that was due could not be used. The other catalog stood in for it. */
  readonly trouble: UpstreamUnavailable | null;
  /** The other way round: why a search by facts failed, so that one by meaning stood in for it. */
  readonly outage?: UpstreamUnavailable;
}

/** How much some work matters. Both can open halfway. */
export interface Errand {
  /** Open once someone looks forward to it, such as after a like. */
  readonly awaited: Latch.Latch;
  /** Open once it is what the listener just asked for. */
  readonly asked: Latch.Latch;
}

/**
 * Set for work that is not what the listener just asked for. A catalog that has
 * to ration its requests keeps some back for that, however much someone looks
 * forward to the rest.
 */
export const InBackground = Context.Reference<Errand | null>("@picky/core/InBackground", {
  defaultValue: () => null,
});

/** Public release metadata. Never a listener's own collection. */
export class ReleaseCatalog extends Context.Service<
  ReleaseCatalog,
  {
    /** Whether it can search by meaning, as far as the settings say. */
    readonly hasMeaning: boolean;
    search(query: string, limit: number): Effect.Effect<Finds, UpstreamUnavailable>;
    /** Finds releases by facts or by meaning. The best matches come first. */
    find(query: CatalogQuery): Effect.Effect<Finds, UpstreamUnavailable>;
    lookUp(releaseId: ReleaseId): Effect.Effect<Release, ReleaseNotFound | UpstreamUnavailable>;
  }
>()("@picky/core/ReleaseCatalog") {}

/** Picky's one persistent agent. */
export class PickyAgent extends Context.Service<
  PickyAgent,
  {
    readonly model: string;
    readonly inference: Inference;
    ask(
      message: string,
      requestId: string,
    ): Effect.Effect<
      { readonly answer: string; readonly estimatedCostUsd: number },
      AgentBusy | AgentFailed | InferenceDisabled | UpstreamUnavailable
    >;
  }
>()("@picky/core/PickyAgent") {}

/** Facts about this process, fixed at startup. */
export class ServiceInfo extends Context.Service<
  ServiceInfo,
  { readonly version: string; readonly mode: Mode; readonly startedAt: DateTime.Utc }
>()("@picky/core/ServiceInfo") {}

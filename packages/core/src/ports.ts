import type {
  AgentBusy,
  AgentFailed,
  AlbumKey,
  Inference,
  InferenceDisabled,
  Mode,
  Release,
  ReleaseId,
  ReleaseNotFound,
  Sleeve,
  SleeveNotCurrent,
  StorageFailed,
  UpstreamUnavailable,
  Verdict,
  Vote,
  VoteHistory,
  VoteId,
  VoteNotLatest,
} from "@picky/contracts";
import { Context, type DateTime, type Effect } from "effect";

/** The crate queue and its votes. One process owns the database behind it. */
export class CrateStore extends Context.Service<
  CrateStore,
  {
    readonly schemaVersion: number;
    readonly current: Effect.Effect<
      { readonly sleeve: Sleeve | null; readonly remaining: number; readonly total: number },
      StorageFailed
    >;
    /** Adds albums that are not in the crate yet and returns how many were new. */
    stock(sleeves: ReadonlyArray<Sleeve>): Effect.Effect<number, StorageFailed>;
    castVote(albumKey: AlbumKey, verdict: Verdict): Effect.Effect<Vote, SleeveNotCurrent | StorageFailed>;
    undoVote(voteId: VoteId): Effect.Effect<{ readonly albumKey: AlbumKey }, VoteNotLatest | StorageFailed>;
    readonly history: Effect.Effect<VoteHistory, StorageFailed>;
  }
>()("@picky/core/CrateStore") {}

/** Public release metadata. Never a listener's own collection. */
export class ReleaseCatalog extends Context.Service<
  ReleaseCatalog,
  {
    search(query: string, limit: number): Effect.Effect<ReadonlyArray<Release>, UpstreamUnavailable>;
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

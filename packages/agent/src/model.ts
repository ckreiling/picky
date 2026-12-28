import type { Api, Model } from "@earendil-works/pi-ai";
import type { Provider } from "@earendil-works/pi-ai/models";
import type { Inference, UpstreamUnavailable } from "@picky/contracts";
import type { Effect } from "effect";

/** The model behind the agent. The rest of the agent does not know which one it is. */
export interface AgentModel {
  readonly inference: Exclude<Inference, "disabled">;
  readonly provider: Provider;
  readonly model: Model<Api>;
  /** Fails with a reason a person can act on, before a run starts. */
  readonly ready: Effect.Effect<void, UpstreamUnavailable>;
}

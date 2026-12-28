import { PickyRpcs, RPC_PATH } from "@picky/contracts";
import { type Duration, Effect, Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { RpcClient, RpcClientError, RpcSerialization } from "effect/rpc";

export class ServiceUnreachable extends Schema.TaggedError<
  ServiceUnreachable,
  { readonly brand: unique symbol }
>()("ServiceUnreachable", { url: Schema.String }) {
  override get message() {
    return `No Picky service answers at ${this.url}. Start one with \`picky serve\`, or check --host and --port.`;
  }
}

export class ServiceTooSlow extends Schema.TaggedError<ServiceTooSlow, { readonly brand: unique symbol }>()(
  "ServiceTooSlow",
  { url: Schema.String },
) {
  override get message() {
    return `The service at ${this.url} took too long to answer. Its log may say why.`;
  }
}

const layerProtocol = (url: string) =>
  RpcClient.layerProtocolHttp({ url: `${url}${RPC_PATH}` }).pipe(
    Layer.provide(RpcSerialization.layerNdjson),
    Layer.provide(FetchHttpClient.layer),
  );

/** A typed client of the running service, for as long as the scope is open. */
export const connect = (url: string) => RpcClient.make(PickyRpcs).pipe(Effect.provide(layerProtocol(url)));

/** Replaces the transport's error with one that says what to do about it. */
export const orUnreachable =
  (url: string) =>
  <A, E, R>(self: Effect.Effect<A, E | RpcClientError.RpcClientError, R>) =>
    self.pipe(
      Effect.mapError((error) =>
        error instanceof RpcClientError.RpcClientError ? new ServiceUnreachable({ url }) : error,
      ),
    );

/** Longer than the 25 seconds the service gives a connector. */
const DEADLINE = "40 seconds";
/** Longer than the 150 seconds the service gives the agent, plus finding its model. */
export const AGENT_DEADLINE = "4 minutes";

/** A dig sends about thirty requests, a few at a time. It may also wait for one that is under way. */
export const DIG_DEADLINE = "3 minutes";

/** Calls the running service once. Everything has to fit in the deadline, connecting included. */
export const callService = <A, E, R>(
  url: string,
  use: (client: Effect.Success<ReturnType<typeof connect>>) => Effect.Effect<A, E, R>,
  deadline: Duration.Input = DEADLINE,
) =>
  Effect.scoped(connect(url).pipe(Effect.flatMap(use))).pipe(
    orUnreachable(url),
    Effect.timeoutOrElse({ duration: deadline, orElse: () => Effect.fail(new ServiceTooSlow({ url })) }),
  );

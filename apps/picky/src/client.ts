import { PickyRpcs, RPC_PATH } from "@picky/contracts";
import { Effect, Layer, Schema } from "effect";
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

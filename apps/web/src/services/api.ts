import { PickyRpcs, RPC_PATH } from "@picky/contracts";
import { Context, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { RpcClient, type RpcClientError, RpcSerialization } from "effect/rpc";

/** The typed client for the service this page came from. */
export class Api extends Context.Service<
  Api,
  RpcClient.FromGroup<typeof PickyRpcs, RpcClientError.RpcClientError>
>()("@picky/web/Api") {
  static readonly layer = Layer.effect(Api, RpcClient.make(PickyRpcs)).pipe(
    Layer.provide(RpcClient.layerProtocolHttp({ url: RPC_PATH })),
    Layer.provide(RpcSerialization.layerNdjson),
    Layer.provide(FetchHttpClient.layer),
  );
}

const UNREACHABLE = "Picky's service did not answer. Check that it is running, then try again.";

/** What to tell the listener. Contract failures already are plain sentences. */
export const failureText = (error: { readonly _tag: string; readonly message: string }) =>
  error._tag === "UiRpcError" ? UNREACHABLE : error.message;

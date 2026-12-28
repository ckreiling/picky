import { PickyRpcs, RPC_PATH } from "@picky/contracts";
import { Context, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { RpcClient, type RpcClientError, RpcSerialization } from "effect/rpc";

/** The page only reads and votes, which is quick. Asking the agent would need longer. */
const DEADLINE_MS = 15_000;

/**
 * Gives up on a call that is not complete in time, down to its last byte, so
 * a service that hangs cannot leave the page waiting forever.
 */
export const fetchWithin = (milliseconds: number) =>
  Layer.effect(
    FetchHttpClient.Fetch,
    Effect.gen(function* () {
      const send = yield* FetchHttpClient.Fetch;
      const bounded: typeof send = Object.assign(
        (input: Request | URL | string, init: RequestInit = {}) => {
          const late = AbortSignal.timeout(milliseconds);
          const signal = init.signal ? AbortSignal.any([init.signal, late]) : late;
          return send(input, { ...init, signal });
        },
        { preconnect: () => undefined },
      );
      return bounded;
    }),
  );

/** The typed client for the service this page came from. */
export class Api extends Context.Service<
  Api,
  RpcClient.FromGroup<typeof PickyRpcs, RpcClientError.RpcClientError>
>()("@picky/web/Api") {
  static readonly layer = Layer.effect(Api, RpcClient.make(PickyRpcs)).pipe(
    Layer.provide(RpcClient.layerProtocolHttp({ url: RPC_PATH })),
    Layer.provide(RpcSerialization.layerNdjson),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(fetchWithin(DEADLINE_MS)),
  );
}

const UNREACHABLE = "Picky's service did not answer. Check that it is running, then try again.";

/** What to tell the listener. Contract failures already are plain sentences. */
export const failureText = (error: { readonly _tag: string; readonly message: string }) =>
  error._tag === "UiRpcError" ? UNREACHABLE : error.message;

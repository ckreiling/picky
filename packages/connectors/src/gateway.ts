import { type UnavailableReason, type Upstream, UpstreamUnavailable } from "@picky/contracts";
import { Context, Effect, Layer, Redacted, Result, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { call } from "./call.ts";

/** The Sprite's own bridge to its connectors. It attaches every credential. */
export const GATEWAY_ORIGIN = "http://sprite.internal";
const GATEWAY_PATH = "/v1/gateway";

const Entry = Schema.Struct({
  provider: Schema.optionalKey(Schema.NullOr(Schema.String)),
  upstream_host: Schema.optionalKey(Schema.NullOr(Schema.String)),
  gateway_base_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
type Entry = typeof Entry.Type;

const GatewayList = Schema.Struct({
  connections: Schema.Array(Entry),
  restricted: Schema.optionalKey(Schema.NullOr(Schema.Array(Entry))),
});
type GatewayList = typeof GatewayList.Type;

// Connectors are matched by what they reach. Their ids and names belong to one
// Sprite, so they never appear here.
const matches: Record<Upstream, (entry: Entry) => boolean> = {
  Discogs: (entry) => entry.upstream_host === "api.discogs.com",
  Pinecone: (entry) => entry.provider === "pinecone",
  "OpenCode Console": (entry) => entry.provider === "opencode_console",
  // The Console connector reaches the same host but does not forward Go requests.
  "OpenCode Go": (entry) => entry.provider === "custom_api" && entry.upstream_host === "opencode.ai",
};

/** Accepts only a URL on the gateway itself, so a bad list cannot redirect requests. */
const gatewayUrl = (value: string | null | undefined): string | undefined => {
  if (value === null || value === undefined || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  const trusted =
    url.origin === GATEWAY_ORIGIN &&
    url.pathname.startsWith(`${GATEWAY_PATH}/`) &&
    url.username === "" &&
    url.search === "" &&
    url.hash === "";
  return trusted ? url.href.replace(/\/+$/, "") : undefined;
};

const pick = (list: GatewayList, upstream: Upstream): Result.Result<Redacted.Redacted, UnavailableReason> => {
  const connected = list.connections.find(matches[upstream]);
  if (connected === undefined) {
    const restricted = list.restricted?.some(matches[upstream]) === true;
    return Result.fail(restricted ? "connector-restricted" : "connector-missing");
  }
  const url = gatewayUrl(connected.gateway_base_url);
  // The URL holds a connection id. Redacting it keeps it out of logs and errors.
  return url === undefined ? Result.fail("invalid-response") : Result.succeed(Redacted.make(url));
};

/** Finds connector URLs at run time, by asking the Sprite which are connected. */
export class ConnectorGateway extends Context.Service<
  ConnectorGateway,
  { baseUrl(upstream: Upstream): Effect.Effect<Redacted.Redacted, UpstreamUnavailable> }
>()("@picky/connectors/ConnectorGateway") {
  static readonly layer = Layer.effect(
    ConnectorGateway,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const [list, forget] = yield* call(
        http,
        HttpClientRequest.get(`${GATEWAY_ORIGIN}${GATEWAY_PATH}/list`),
        GatewayList,
      ).pipe(
        // Only a good answer is kept. A failed discovery is asked again next time.
        Effect.cachedInvalidateWithTTL((exit) => (exit._tag === "Success" ? "1 minute" : 0)),
      );
      const find = (upstream: Upstream) =>
        list.pipe(
          Effect.mapError(({ reason }) => (reason === "invalid-response" ? reason : "gateway-unreachable")),
          Effect.flatMap((found) => Effect.fromResult(pick(found, upstream))),
          Effect.mapError((reason) => new UpstreamUnavailable({ upstream, reason })),
        );
      return ConnectorGateway.of({
        // The kept list may be older than a connector that was just set up, so
        // "missing" is only believed when a new list says it too.
        baseUrl: (upstream) =>
          find(upstream).pipe(
            Effect.catchIf(
              ({ reason }) => reason === "connector-missing",
              () => forget.pipe(Effect.andThen(find(upstream))),
            ),
          ),
      });
    }),
  );
}

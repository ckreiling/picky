import { BunServices } from "@effect/platform-bun";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, FileSystem, Layer, Scope } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { callService, connect } from "../src/client.ts";
import { layerService, type ServiceOptions } from "../src/service.ts";
import { clientUrl } from "../src/settings.ts";

// Starts the real service: HTTP, RPC, SQLite and the scripted agent. Only the
// web app is a stand-in, so these tests do not need a build.

const host = "127.0.0.1";

/** Asks the system for a port nobody uses. */
const freePort = Effect.sync(() => {
  const server = Bun.listen({ hostname: host, port: 0, socket: { data: () => undefined } });
  const { port } = server;
  server.stop(true);
  return port;
});

const workspace = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  const root = yield* files.makeTempDirectoryScoped({ prefix: "picky-service-" });
  yield* files.makeDirectory(`${root}/web`);
  yield* files.writeFileString(`${root}/web/index.html`, "<!doctype html><title>stand-in</title>");
  const options: ServiceOptions = {
    host,
    port: yield* freePort,
    mode: "fixture",
    directory: `${root}/data`,
    catalog: undefined,
    allowPaidInference: false,
    webRoot: `${root}/web`,
  };
  return options;
});

const start = Effect.fnUntraced(function* (options: ServiceOptions) {
  const scope = yield* Scope.make();
  yield* Layer.buildWithScope(layerService(options), scope).pipe(
    Effect.onError(() => Scope.close(scope, Exit.void)),
  );
  return { url: clientUrl(options), stop: Scope.close(scope, Exit.void) };
});

const get = (url: string, headers: Record<string, string> = {}) =>
  HttpClient.execute(HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders(headers)));

const Platform = Layer.merge(BunServices.layer, FetchHttpClient.layer);

describe("callService", () => {
  it.live("gives up on a service that accepts the call and never answers", () =>
    Effect.gen(function* () {
      const hanging = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({ hostname: host, port: 0, fetch: () => Promise.withResolvers<Response>().promise }),
        ),
        (server) => Effect.promise(() => server.stop(true)),
      );
      const url = `http://${host}:${hanging.port}`;
      const failure = yield* Effect.flip(
        callService(url, (client) => client.serviceStatus({}), "100 millis"),
      );
      assert.strictEqual(failure._tag, "ServiceTooSlow");
    }),
  );
});

describe("the service", () => {
  it.live("answers the same crate over RPC and HTTP, and keeps a vote across a restart", () =>
    Effect.gen(function* () {
      const options = yield* workspace;
      const before = yield* start(options);
      const client = yield* connect(before.url);
      const { sleeve } = yield* client.openCrate({});
      assert(sleeve !== null);
      const vote = yield* client.castVote({ albumKey: sleeve.albumKey, verdict: "like" });

      const overHttp = yield* get(`${before.url}/api/crate`);
      assert.deepInclude(yield* overHttp.json, { mode: "fixture", remaining: 5, total: 6 });
      yield* before.stop;

      const after = yield* start(options);
      const again = yield* connect(after.url);
      assert.strictEqual((yield* again.openCrate({})).remaining, 5);
      assert.deepStrictEqual((yield* again.voteHistory({})).recent, [vote]);
      yield* again.undoVote({ voteId: vote.voteId });
      assert.deepStrictEqual((yield* again.openCrate({})).sleeve, sleeve);
      yield* after.stop;
    }).pipe(Effect.provide(Platform)),
  );

  it.live("carries typed failures and the agent's answer to the client", () =>
    Effect.gen(function* () {
      const options = yield* workspace;
      const { stop, url } = yield* start(options);
      const client = yield* connect(url);
      const { sleeve } = yield* client.openCrate({});
      assert(sleeve !== null);
      yield* client.castVote({ albumKey: sleeve.albumKey, verdict: "pass" });
      const failure = yield* Effect.flip(client.castVote({ albumKey: sleeve.albumKey, verdict: "like" }));
      assert.strictEqual(failure._tag, "SleeveNotCurrent");

      const reply = yield* client.askAgent({ message: "What is next?", requestId: "request-0001" });
      assert.include(reply.answer, "Night Ferry Dub");
      assert.strictEqual(reply.estimatedCostUsd, 0);
      yield* stop;
    }).pipe(Effect.provide(Platform)),
  );

  it.live("refuses requests that another website sends", () =>
    Effect.gen(function* () {
      const { stop, url } = yield* start(yield* workspace);
      const status = (path: string, headers: Record<string, string>) =>
        get(`${url}${path}`, headers).pipe(Effect.map((response) => response.status));
      assert.strictEqual(yield* status("/api/status", {}), 200);
      assert.strictEqual(yield* status("/api/status", { "sec-fetch-site": "same-origin" }), 200);
      assert.strictEqual(yield* status("/api/status", { "sec-fetch-site": "cross-site" }), 403);
      assert.strictEqual(yield* status("/api/status", { origin: "https://elsewhere.example" }), 403);
      const link = {
        "sec-fetch-site": "cross-site",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      };
      const page = yield* get(url, link);
      assert.strictEqual(page.status, 200);
      assert.include(page.headers["content-security-policy"], "frame-ancestors 'none'");
      yield* stop;
    }).pipe(Effect.provide(Platform)),
  );

  it.live("explains each reason it cannot start", () =>
    Effect.gen(function* () {
      const options = yield* workspace;
      const { stop } = yield* start(options);
      const reason = (changes: Partial<ServiceOptions>) =>
        Effect.flip(start({ ...options, ...changes })).pipe(Effect.map(({ _tag }) => _tag));

      assert.strictEqual(yield* reason({ port: yield* freePort }), "DataDirectoryInUse");
      assert.strictEqual(yield* reason({ directory: `${options.directory}-2` }), "CannotListen");
      assert.strictEqual(yield* reason({ webRoot: `${options.directory}/none` }), "WebAppNotBuilt");
      yield* stop;
      // Nothing of the failed starts is left behind: the directory is free again.
      const next = yield* start(options);
      yield* next.stop;
    }).pipe(Effect.provide(Platform)),
  );

  it.live("starts live mode without a connector, and keeps paid inference off", () =>
    Effect.gen(function* () {
      const { stop, url } = yield* start({ ...(yield* workspace), mode: "live" });
      const client = yield* connect(url);
      assert.deepStrictEqual(yield* client.openCrate({}), {
        mode: "live",
        sleeve: null,
        remaining: 0,
        total: 0,
      });
      const search = yield* Effect.flip(client.searchCatalog({ query: "dub" }));
      assert.deepInclude(search, { _tag: "UpstreamUnavailable", reason: "not-configured" });
      const ask = yield* Effect.flip(client.askAgent({ message: "Hi", requestId: "request-0001" }));
      assert.strictEqual(ask._tag, "InferenceDisabled");
      yield* stop;
    }).pipe(Effect.provide(Platform)),
  );
});

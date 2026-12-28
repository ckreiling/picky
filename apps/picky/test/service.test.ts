import { BunServices } from "@effect/platform-bun";
import { assert, describe, it } from "@effect/vitest";
import { VoteId } from "@picky/contracts";
import { Effect, Exit, FileSystem, Layer, Scope } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { callService, connect } from "../src/client.ts";
import { layerService, type ServiceOptions } from "../src/service.ts";
import { clientUrl } from "../src/settings.ts";
import { makeFakeGateway } from "./fake-gateway.ts";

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

/** Starts it again on the same data. On another port, or this process could reuse a connection that just closed. */
const restart = Effect.fnUntraced(function* (options: ServiceOptions) {
  return yield* start({ ...options, port: yield* freePort });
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
      const { remaining, sleeve } = yield* client.openCrate({});
      assert(sleeve !== null);
      assert.strictEqual(remaining, 6);
      const vote = yield* client.castVote({ albumKey: sleeve.albumKey, verdict: "like" });
      // The vote leaves few enough for a dig. This waits for it, so the counts stand still.
      yield* client.digNow({ force: false, wait: true });
      const crate = yield* client.openCrate({});
      assert.isAbove(crate.remaining, 5);

      const overHttp = yield* get(`${before.url}/api/crate`);
      const { total } = crate;
      assert.deepInclude(yield* overHttp.json, { mode: "fixture", remaining: total - 1, total });
      yield* before.stop;

      const after = yield* restart(options);
      const again = yield* connect(after.url);
      assert.deepStrictEqual((yield* again.openCrate({})).sleeve, crate.sleeve);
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

  it.live("starts live mode without a connector, says so, and keeps paid inference off", () =>
    Effect.gen(function* () {
      const noConnectors: typeof fetch = Object.assign(
        () => Promise.resolve(Response.json({ connections: [], restricted: [] })),
        { preconnect: () => undefined },
      );
      const { stop, url } = yield* start({ ...(yield* workspace), mode: "live", fetch: noConnectors });
      const client = yield* connect(url);
      yield* client.digNow({ force: true, wait: true });
      const { dig, sleeve } = yield* client.openCrate({});
      assert.isNull(sleeve);
      assert.include(dig.last?.problem, "Discogs is unavailable");
      assert.isNotNull(dig.nextTryAt);
      const search = yield* Effect.flip(client.searchCatalog({ query: "dub" }));
      assert.deepInclude(search, { _tag: "UpstreamUnavailable", reason: "connector-missing" });
      const ask = yield* Effect.flip(client.askAgent({ message: "Hi", requestId: "request-0001" }));
      assert.strictEqual(ask._tag, "InferenceDisabled");
      yield* stop;
    }).pipe(Effect.provide(Platform)),
  );
});

describe("digging in live mode", () => {
  const live = Effect.gen(function* () {
    const gateway = makeFakeGateway();
    const options: ServiceOptions = { ...(yield* workspace), mode: "live", fetch: gateway.fetch };
    return { gateway, options };
  });

  it.live("fills an empty crate, follows a like, and keeps both across a restart", () =>
    Effect.gen(function* () {
      const { gateway, options } = yield* live;
      const before = yield* start(options);
      const client = yield* connect(before.url);
      yield* client.digNow({ force: false, wait: true });
      const opened = yield* client.openCrate({});
      const { sleeve } = opened;
      assert(sleeve !== null);
      assert.isAtLeast(opened.remaining, 6);
      assert.strictEqual(sleeve.lane, "start");
      assert.isAbove(sleeve.release.videos.length, 0);
      assert.isNotNull(opened.next?.coverUrl);

      yield* client.castVote({ albumKey: sleeve.albumKey, verdict: "like" });
      yield* client.digNow({ force: true, wait: true });
      const lanes: Array<string> = [];
      for (let count = 0; count < 6; count += 1) {
        const { sleeve: next } = yield* client.openCrate({});
        assert(next !== null);
        lanes.push(next.lane);
        if (next.lane === "close") {
          // A pick that says it follows a like has to name something both records have.
          assert.isTrue(next.evidence.some((fact) => fact.includes(sleeve.release.title)));
          assert.isTrue(next.evidence.some((fact) => /^(?:Here, |Same|Shared)/.test(fact)));
        }
        yield* client.castVote({ albumKey: next.albumKey, verdict: "pass" });
      }
      assert.include(lanes, "close");
      const { sleeve: waiting } = yield* client.openCrate({});
      yield* before.stop;

      const after = yield* restart(options);
      const again = yield* connect(after.url);
      assert.deepStrictEqual((yield* again.openCrate({})).sleeve, waiting);
      assert.deepStrictEqual((yield* again.listLikes({})).likes[0]?.sleeve, sleeve);
      yield* after.stop;

      // Only these two public routes. Never a collection, a wantlist or an identity.
      assert.deepStrictEqual(
        gateway.paths.filter((path) => path !== "/database/search" && !/^\/releases\/\d+$/.test(path)),
        [],
      );
    }).pipe(Effect.provide(Platform)),
  );

  it.live("turns the next records when the listener steers, pauses a thread or imports a collection", () =>
    Effect.gen(function* () {
      const { options } = yield* live;
      const { stop, url } = yield* start(options);
      const client = yield* connect(url);
      yield* client.digNow({ force: false, wait: true });
      const { sleeve: front } = yield* client.openCrate({});
      assert(front !== null);

      const { direction } = yield* client.steerDig({ text: "Italian soundtracks", scope: "crate" });
      assert.deepStrictEqual(direction?.reading.styles, ["Soundtrack"]);
      yield* client.digNow({ force: true, wait: true });
      // The record on screen stays. The one behind it is what was asked for.
      assert.deepStrictEqual((yield* client.openCrate({})).sleeve, front);
      yield* client.castVote({ albumKey: front.albumKey, verdict: "pass" });
      const { sleeve: asked, trails } = yield* client.openCrate({});
      assert(asked !== null);
      assert.deepInclude(asked.release, { country: "Italy", styles: ["Soundtrack"] });
      assert.match(asked.note, /^Soundtrack released in Italy, as you asked/);

      const soundtrack = trails.find(({ thread }) => thread.id === "style:soundtrack")?.thread;
      assert(soundtrack !== undefined);
      // A page that still shows an older direction clears that one or nothing, also when it asks twice.
      const refused = yield* Effect.flip(
        client.steerDig({ text: null, scope: "crate", replaces: "dub from Jamaica" }),
      );
      assert(refused._tag === "DirectionReplaced");
      assert.include(refused.message, "Italian soundtracks");
      // Nor does an Undo of what was cleared bring that back over it.
      const late = client.steerDig({ text: "dub from Jamaica", scope: "crate", replaces: null });
      assert((yield* Effect.flip(late))._tag === "DirectionReplaced");
      // Each change says what it replaced, however quickly it follows the last.
      const steered = yield* client.steerDig({ text: "Italian soundtracks", scope: "crate" });
      assert.deepInclude(steered.before, { votesLeft: 11 });
      const again = yield* client.steerDig({ text: "Italian soundtracks", scope: "crate" });
      assert.deepStrictEqual(again.before, again.direction);
      const cleared = yield* client.steerDig({ text: null, scope: "crate" });
      assert.deepInclude(cleared.before, { text: "Italian soundtracks", votesLeft: 12 });
      const stances = yield* Effect.forEach(["more", "pause", "pause"] as const, (stance) =>
        client.setThread({ thread: soundtrack, stance }),
      );
      assert.deepStrictEqual(
        stances.map(({ before }) => before),
        ["auto", "more", "pause"],
      );
      yield* client.castVote({ albumKey: asked.albumKey, verdict: "pass" });
      const { sleeve: other } = yield* client.openCrate({});
      assert(other !== null);
      assert.notInclude(other.release.styles, "Soundtrack");

      const before = yield* client.openCrate({});
      yield* client.castVote({ albumKey: other.albumKey, verdict: "like" });
      const { sleeve: next } = yield* client.openCrate({});
      assert(next !== null && next.release.source._tag === "Discogs");
      yield* client.undoVote({ voteId: (yield* client.voteHistory({})).recent[0]?.voteId ?? VoteId.make(1) });
      assert.deepStrictEqual((yield* client.openCrate({})).sleeve, before.sleeve);
      const row = `${next.release.source.releaseId},${next.release.artist},${next.release.title}`;
      const imported = yield* client.importCollection({ csv: `release_id,Artist,Title\n${row}` });
      assert.deepStrictEqual(imported, { owned: 1, skippedRows: 0 });
      yield* client.castVote({ albumKey: other.albumKey, verdict: "pass" });
      assert.notStrictEqual((yield* client.openCrate({})).sleeve?.albumKey, next.albumKey);
      yield* stop;
    }).pipe(Effect.provide(Platform)),
  );

  it.live("keeps the crate when the catalog goes down, and says what is wrong", () =>
    Effect.gen(function* () {
      const { gateway, options } = yield* live;
      const { stop, url } = yield* start(options);
      const client = yield* connect(url);
      const { remaining: before } = yield* client.digNow({ force: false, wait: true });
      gateway.state.isDown = true;
      const { report } = yield* client.digNow({ force: true, wait: true });
      assert.strictEqual(report?.added, 0);
      const { dig, remaining, sleeve } = yield* client.openCrate({});
      assert.isNotNull(sleeve);
      assert.strictEqual(remaining, before);
      assert.include(dig.last?.problem, "rejected");
      yield* stop;
    }).pipe(Effect.provide(Platform)),
  );
});

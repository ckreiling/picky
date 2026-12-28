import { assert, describe, it } from "@effect/vitest";
import { ReleaseId } from "@picky/contracts";
import { type CatalogQuery, InBackground, ReleaseCatalog } from "@picky/core";
import { Duration, Effect, Fiber, Latch, Layer, Redacted } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import { type CatalogLocation, ConnectorGateway, layerLiveCatalog, OpenCodeConsole } from "../src/index.ts";

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: unknown;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const connection = (provider: string, upstream_host: string) => ({
  provider,
  upstream_host,
  gateway_base_url: `http://sprite.internal/v1/gateway/${provider}/synthetic-connection`,
});

const everyConnector = {
  connections: [
    connection("custom_api", "api.discogs.com"),
    connection("pinecone", "api.pinecone.io"),
    connection("opencode_console", "opencode.ai"),
  ],
  restricted: [],
};

const LOCATION = { index: "test index", namespace: "test-namespace" };

/** Answers from a script instead of the network, and records what was sent. */
const scripted = (
  answer: (sent: Sent, count: number) => Response,
  list: unknown = everyConnector,
  location: CatalogLocation | null = LOCATION,
  /** How long an answer takes. */
  delay: (count: number) => Duration.Input = () => 0,
) => {
  const sent: Array<Sent> = [];
  const http = HttpClient.make((request, url) =>
    Effect.gen(function* () {
      if (url.pathname === "/v1/gateway/list") return HttpClientResponse.fromWeb(request, json(list));
      const { body } = request;
      const entry: Sent = {
        method: request.method,
        url: url.href,
        headers: request.headers,
        body: body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(body.body)) : undefined,
      };
      sent.push(entry);
      const count = sent.length;
      const response = HttpClientResponse.fromWeb(request, answer(entry, count));
      const wait = Duration.fromInputUnsafe(delay(count));
      return Duration.toMillis(wait) === 0 ? response : yield* Effect.as(Effect.sleep(wait), response);
    }),
  );
  const layer = Layer.merge(layerLiveCatalog(location ?? undefined), OpenCodeConsole.layer).pipe(
    Layer.provide(ConnectorGateway.layer),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
  );
  return { layer, sent };
};

const release = {
  id: 7,
  title: "Synthetic Tides",
  artists: [{ id: 3, name: "The Placeholders (3)" }, { name: "Null Island" }],
  year: 0,
  country: "",
  master_id: 0,
  labels: [{ name: "Example (2)", catno: "EX-1" }],
  formats: [{ name: "Vinyl", descriptions: ["LP", "Album"] }],
  images: [{ type: "primary", uri: "https://elsewhere.example/cover.jpg" }],
};

const lookUp = Effect.gen(function* () {
  const catalog = yield* ReleaseCatalog;
  return yield* catalog.lookUp(ReleaseId.make(7));
});

describe("Discogs", () => {
  it.effect("turns a release into Picky's shape and treats zero and blank as unknown", () => {
    const { layer, sent } = scripted(() => json(release));
    return Effect.gen(function* () {
      assert.deepStrictEqual(yield* lookUp, {
        source: { _tag: "Discogs", releaseId: ReleaseId.make(7), masterId: null },
        artist: "The Placeholders, Null Island",
        title: "Synthetic Tides",
        year: null,
        country: null,
        label: "Example",
        catalogNumber: "EX-1",
        pressing: "Vinyl, LP, Album",
        genres: [],
        styles: [],
        coverUrl: null,
        videos: [],
        credits: [],
        leaders: [{ artistId: 3, name: "The Placeholders" }],
      });
      assert.deepStrictEqual(
        sent.map(({ method, url }) => `${method} ${new URL(url).pathname}`),
        ["GET /v1/gateway/custom_api/synthetic-connection/releases/7"],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps the videos and credits it can use", () => {
    const { layer } = scripted(() =>
      json({
        ...release,
        images: [
          { type: "secondary", uri: "https://i.discogs.com/front.jpg" },
          { type: "secondary", uri: "https://i.discogs.com/back.jpg" },
        ],
        videos: [
          { uri: "https://www.youtube.com/watch?v=abcdefghijk", title: "Side A", duration: 61, embed: true },
          { uri: "https://youtu.be/abcdefghijk", title: "The same again", duration: 61, embed: true },
          { uri: "https://www.youtube.com/watch?v=lmnopqrstuv", title: "", duration: 0, embed: true },
          { uri: "https://www.youtube.com/watch?v=notembedded", title: "No", duration: 5, embed: false },
          { uri: "https://elsewhere.example/watch?v=abcdefghij0", title: "No", duration: 5, embed: true },
        ],
        extraartists: [
          { id: 5, name: "Ada Example (4)", role: "Drums", tracks: "A1" },
          { id: 0, name: "Nobody", role: "Bass", tracks: "" },
        ],
      }),
    );
    return Effect.gen(function* () {
      const found = yield* lookUp;
      assert.strictEqual(found.coverUrl, "https://i.discogs.com/front.jpg");
      assert.deepStrictEqual(found.videos, [
        { youtubeId: "abcdefghijk", title: "Side A", seconds: 61 },
        { youtubeId: "lmnopqrstuv", title: "Untitled video", seconds: null },
      ]);
      assert.deepStrictEqual(found.credits, [
        { artistId: 5, name: "Ada Example", role: "Drums", tracks: "A1" },
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("tells a missing release apart from an unavailable connector", () =>
    Effect.gen(function* () {
      const missing = yield* Effect.flip(lookUp).pipe(Effect.provide(scripted(() => json({}, 404)).layer));
      assert.strictEqual(missing._tag, "ReleaseNotFound");
      const refused = yield* Effect.flip(lookUp).pipe(Effect.provide(scripted(() => json({}, 403)).layer));
      assert.deepInclude(refused, { _tag: "UpstreamUnavailable", reason: "rejected" });
      const garbled = yield* Effect.flip(lookUp).pipe(
        Effect.provide(scripted(() => json({ id: "x" })).layer),
      );
      assert.deepInclude(garbled, { _tag: "UpstreamUnavailable", reason: "invalid-response" });
    }),
  );

  it.live("retries a passing failure and gives up after two retries", () =>
    Effect.gen(function* () {
      const recovers = scripted((_, count) => (count === 1 ? json({}, 503) : json(release)));
      assert.strictEqual((yield* lookUp.pipe(Effect.provide(recovers.layer))).title, "Synthetic Tides");
      assert.strictEqual(recovers.sent.length, 2);

      const down = scripted(() => json({}, 503));
      const failure = yield* Effect.flip(lookUp).pipe(Effect.provide(down.layer));
      assert.deepInclude(failure, { _tag: "UpstreamUnavailable", reason: "upstream-failed" });
      assert.strictEqual(down.sent.length, 3);
    }),
  );

  it.effect("does not wait out a long rate limit", () => {
    const { layer, sent } = scripted(() => json({}, 429, { "retry-after": "600" }));
    return Effect.gen(function* () {
      assert.deepInclude(yield* Effect.flip(lookUp), { reason: "rate-limited" });
      assert.strictEqual(sent.length, 1);
    }).pipe(Effect.provide(layer));
  });
});

const found = {
  id: 21,
  title: "The Placeholders (3) - Synthetic Tides - Live",
  year: "1979",
  country: "France",
  master_id: 0,
  label: ["Example (2)"],
  format: ["Vinyl", "LP"],
  style: ["Dub"],
  user_data: { in_collection: true, in_wantlist: true },
};

const find = (query: Partial<CatalogQuery>) =>
  Effect.gen(function* () {
    const catalog = yield* ReleaseCatalog;
    return yield* catalog.find({ text: "french dub", depth: "wanted", limit: 5, ...query });
  });

const isPinecone = ({ url }: Sent) => url.includes("/indexes/");

describe("a dig's search", () => {
  it.effect("asks Discogs for facts, and drops what it says about the connected account", () => {
    const { layer, sent } = scripted(() => json({ results: [found] }));
    return Effect.gen(function* () {
      const {
        releases: [release],
      } = yield* find({ styles: ["Dub"], country: "France", years: { from: 1975, to: 1985 } });
      assert.deepInclude(release, {
        artist: "The Placeholders",
        title: "Synthetic Tides - Live",
        year: 1979,
        label: "Example",
      });
      assert.notInclude(JSON.stringify(release), "collection");
      const { pathname, searchParams } = new URL(sent[0]?.url ?? "");
      assert.isTrue(pathname.endsWith("/database/search"));
      assert.deepInclude(Object.fromEntries(searchParams), {
        type: "release",
        style: "Dub",
        country: "France",
        year: "1975-1985",
      });
    }).pipe(Effect.provide(layer));
  });

  it.effect("carries on with one catalog when the other is down", () =>
    Effect.gen(function* () {
      const match = { _id: "12", artist: "Null Island", title: "Zero" };
      const noDiscogs = scripted((sent) => (isPinecone(sent) ? json({ matches: [match] }) : json({}, 403)));
      const stoodIn = yield* find({}).pipe(Effect.provide(noDiscogs.layer));
      assert.strictEqual(stoodIn.releases[0]?.title, "Zero");
      const noIndex = scripted((sent) => (isPinecone(sent) ? json({}, 403) : json({ results: [found] })));
      const deep = yield* find({ depth: "deep" }).pipe(Effect.provide(noIndex.layer));
      assert.strictEqual(deep.releases[0]?.artist, "The Placeholders");
      // The listener set the index up, so a dig says that it did without it.
      assert.isFalse(deep.byMeaning);
      assert.strictEqual(deep.trouble?.upstream, "Pinecone");
      // The index knows no credits. Guessing would put a wrong name in a note.
      const failure = yield* Effect.flip(find({ credit: { artistId: 5, name: "Ada Example" } })).pipe(
        Effect.provide(noDiscogs.layer),
      );
      assert.strictEqual(failure.upstream, "Discogs");
    }),
  );
});

describe("the pace of requests", () => {
  it.effect("asks the same thing once, and waits instead of going over Discogs' limit", () => {
    const { layer, sent } = scripted((_, count) => json({ ...release, id: count }));
    return Effect.gen(function* () {
      const catalog = yield* ReleaseCatalog;
      yield* catalog.lookUp(ReleaseId.make(7));
      yield* catalog.lookUp(ReleaseId.make(7));
      assert.strictEqual(sent.length, 1);
      const many = yield* Effect.forkChild(
        Effect.forEach(
          Array.from({ length: 99 }, (_, index) => ReleaseId.make(index + 100)),
          (id) => catalog.lookUp(id),
          { concurrency: 10 },
        ),
      );
      yield* TestClock.adjust("59 seconds");
      assert.isAtMost(sent.length, 60);
      yield* TestClock.adjust("1 minute");
      yield* Fiber.join(many);
      assert.strictEqual(sent.length, 100);
    }).pipe(Effect.provide(layer));
  });
});

const lookUpMany = (from: number, length: number) =>
  Effect.flatMap(ReleaseCatalog, (catalog) =>
    Effect.forEach(
      Array.from({ length }, (_, index) => ReleaseId.make(from + index)),
      (id) => catalog.lookUp(id),
      { concurrency: 4 },
    ),
  );

const makeErrand = Effect.all({ awaited: Latch.make(false), asked: Latch.make(false) });

describe("the pace of background work", () => {
  it.effect("leaves requests for what the listener asks, which does not wait behind it", () => {
    const { layer, sent } = scripted((_, count) => json({ ...release, id: count }));
    return Effect.gen(function* () {
      const dig = yield* Effect.forkChild(
        lookUpMany(100, 60).pipe(Effect.provideService(InBackground, yield* makeErrand)),
      );
      yield* TestClock.adjust("5 seconds");
      assert.strictEqual(sent.length, 30);
      // While the dig waits for its next turn, a request gets all of its own at once.
      yield* lookUpMany(1000, 24);
      assert.strictEqual(sent.length, 54);
      yield* TestClock.adjust("3 minutes");
      yield* Fiber.join(dig);
      assert.strictEqual(sent.length, 84);
    }).pipe(Effect.provide(layer));
  });

  it.effect("hurries what someone starts to wait for, whoever asked for it first", () => {
    const { layer, sent } = scripted((_, count) => json({ ...release, id: count }));
    return Effect.gen(function* () {
      const catalog = yield* ReleaseCatalog;
      const errand = yield* makeErrand;
      const dig = yield* Effect.forkChild(
        lookUpMany(100, 50).pipe(Effect.provideService(InBackground, errand)),
      );
      yield* TestClock.adjust("5 seconds");
      assert.strictEqual(sent.length, 30);
      // The next one of the dig is already in the queue. The listener opens the same record.
      yield* catalog.lookUp(ReleaseId.make(130));
      assert.strictEqual(sent.length, 31);
      // Now the listener looks forward to the whole dig. It still leaves some for what they ask next.
      yield* errand.awaited.open;
      yield* TestClock.adjust("1 second");
      assert.strictEqual(sent.length, 42);
      yield* errand.asked.open;
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(dig);
      assert.strictEqual(sent.length, 50);
    }).pipe(Effect.provide(layer));
  });

  it.effect("gets its turn, however much the listener asks for", () => {
    const { layer, sent } = scripted((_, count) => json({ ...release, id: count }));
    return Effect.gen(function* () {
      // More than Discogs allows, so there is always someone in the queue.
      const asking = yield* Effect.forkChild(lookUpMany(1000, 1000));
      yield* TestClock.adjust("5 seconds");
      const dig = yield* Effect.forkChild(
        lookUpMany(100, 2).pipe(Effect.provideService(InBackground, yield* makeErrand)),
      );
      const counts = Array.of<number>();
      for (let second = 0; second < 240; second += 1) {
        yield* TestClock.adjust("1 second");
        counts.push(sent.length);
      }
      yield* Fiber.join(dig);
      counts.slice(60).forEach((count, second) => {
        assert.isAtMost(count - (counts[second] ?? 0), 54);
      });
      yield* Fiber.interrupt(asking);
    }).pipe(Effect.provide(layer));
  });
});

describe("the pace next to others on the same account", () => {
  it.effect("leaves room for what Discogs counted and Picky did not send", () => {
    const { layer, sent } = scripted((_, count) =>
      // Something else sent 40 in the last minute, and nothing since.
      json({ ...release, id: count }, 200, count > 14 ? {} : { "x-discogs-ratelimit-used": `${count + 40}` }),
    );
    return Effect.gen(function* () {
      const many = yield* Effect.forkChild(lookUpMany(100, 30));
      yield* TestClock.adjust("1 millis");
      assert.isAtLeast(sent.length, 12);
      assert.isAtMost(sent.length, 14);
      yield* TestClock.adjust("2 minutes");
      yield* Fiber.join(many);
      assert.strictEqual(sent.length, 30);
    }).pipe(Effect.provide(layer));
  });

  it.effect("never sends more than both together may, for as long as the others count", () => {
    /** When each request came, Picky's own and a burst of 40 by something else just before the first. */
    const times: Array<number> = [];
    let clock = 0;
    const countedAt = (now: number) =>
      (now < 60_000 ? 40 : 0) + times.filter((at) => at > now - 60_000).length;
    const { layer, sent } = scripted((_, count) => {
      times.push(clock);
      return json({ ...release, id: count }, 200, { "x-discogs-ratelimit-used": `${countedAt(clock)}` });
    });
    return Effect.gen(function* () {
      const many = yield* Effect.forkChild(lookUpMany(100, 80));
      let most = 0;
      for (; clock < 180_000; clock += 500) {
        yield* TestClock.adjust(clock === 0 ? "1 millis" : "500 millis");
        most = Math.max(most, countedAt(clock));
      }
      yield* Fiber.join(many);
      assert.strictEqual(sent.length, 80);
      assert.isAtMost(most, 60);
    }).pipe(Effect.provide(layer));
  });

  it.effect("takes the highest count of requests that were under way together, whichever came first", () => {
    // Four go out together. Discogs gets the last one first, on top of 56 by something else.
    const { layer, sent } = scripted(
      (_, count) =>
        json({ ...release, id: count }, 200, {
          "x-discogs-ratelimit-used": `${count > 4 ? 61 : 61 - count}`,
        }),
      everyConnector,
      LOCATION,
      (count) => `${10 - count} millis`,
    );
    return Effect.gen(function* () {
      const catalog = yield* ReleaseCatalog;
      for (let id = 1; id <= 4; id += 1) {
        yield* Effect.forkChild(catalog.lookUp(ReleaseId.make(id)));
        yield* TestClock.adjust("1 millis");
      }
      yield* TestClock.adjust("1 second");
      const more = yield* Effect.forkChild(lookUpMany(100, 10));
      yield* TestClock.adjust("50 seconds");
      assert.strictEqual(sent.length, 4);
      yield* TestClock.adjust("5 minutes");
      yield* Fiber.interrupt(more);
    }).pipe(Effect.provide(layer));
  });

  it.effect("finds out soon that the others stopped, for what the listener asked", () => {
    let others = 45;
    const { layer, sent } = scripted((_, count) =>
      json({ ...release, id: count }, 200, { "x-discogs-ratelimit-used": `${count + others}` }),
    );
    return Effect.gen(function* () {
      const many = yield* Effect.forkChild(lookUpMany(100, 30));
      yield* TestClock.adjust("1 second");
      assert.isAtMost(sent.length + others, 54);
      others = 0;
      yield* TestClock.adjust("6 seconds");
      yield* Fiber.join(many);
      assert.strictEqual(sent.length, 30);
    }).pipe(Effect.provide(layer));
  });

  it.effect("sends no probes for work that nobody waits for, however long it waited", () => {
    const { layer, sent } = scripted((_, count) =>
      json({ ...release, id: count }, 200, { "x-discogs-ratelimit-used": `${count + 54}` }),
    );
    return Effect.gen(function* () {
      const dig = yield* Effect.forkChild(
        lookUpMany(100, 10).pipe(Effect.provideService(InBackground, yield* makeErrand)),
      );
      yield* TestClock.adjust("30 seconds");
      assert.strictEqual(sent.length, 1);
      // What the listener opens may be a probe, and brings a fresh count.
      yield* lookUpMany(1000, 1);
      assert.strictEqual(sent.length, 2);
      // The dig joins the queue in front after a minute, which is no reason to go past the limit.
      yield* TestClock.adjust("50 seconds");
      assert.strictEqual(sent.length, 2);
      yield* TestClock.adjust("5 minutes");
      yield* Fiber.interrupt(dig);
    }).pipe(Effect.provide(layer));
  });

  it.effect("does not ask again at once when the limit was used up, and then waits for room", () => {
    const { layer, sent } = scripted((_, count) =>
      count === 1 ? json({}, 429, { "x-discogs-ratelimit-used": "60" }) : json(release),
    );
    return Effect.gen(function* () {
      const failure = yield* Effect.flip(lookUp);
      assert.deepInclude(failure, { _tag: "UpstreamUnavailable", reason: "rate-limited" });
      assert.strictEqual(sent.length, 1);
      const later = yield* Effect.forkChild(lookUp);
      yield* TestClock.adjust("59 seconds");
      assert.strictEqual(sent.length, 1);
      yield* TestClock.adjust("2 seconds");
      assert.strictEqual((yield* Fiber.join(later)).title, "Synthetic Tides");
    }).pipe(Effect.provide(layer));
  });
});

describe("the pace of retries", () => {
  it.effect("counts every attempt against Discogs' limit, not every question", () => {
    const { layer, sent } = scripted(() => json({}, 503));
    return Effect.gen(function* () {
      const catalog = yield* ReleaseCatalog;
      const many = yield* Effect.forkChild(
        Effect.forEach(
          Array.from({ length: 40 }, (_, index) => ReleaseId.make(index + 100)),
          (id) => Effect.exit(catalog.lookUp(id)),
          { concurrency: 40 },
        ),
      );
      yield* TestClock.adjust("59 seconds");
      assert.isAtMost(sent.length, 54);
      yield* TestClock.adjust("5 minutes");
      yield* Fiber.join(many);
    }).pipe(Effect.provide(layer));
  });
});

describe("Pinecone", () => {
  const search = Effect.gen(function* () {
    const catalog = yield* ReleaseCatalog;
    return yield* catalog.search("quiet piano", 3);
  });

  it.effect("sends only a bounded search, and skips entries without a name", () => {
    const { layer, sent } = scripted(() =>
      json({
        matches: [
          { _id: "12", artist: "Null Island", title: "Zero", year: 1980.0, master_id: 34.0 },
          { _id: "13", artist: "", title: "Nameless" },
        ],
      }),
    );
    return Effect.gen(function* () {
      const found = yield* search;
      assert.deepStrictEqual(
        found.releases.map(({ source, title }) => ({ source, title })),
        [{ source: { _tag: "Discogs", releaseId: ReleaseId.make(12), masterId: 34 }, title: "Zero" }],
      );
      const [request] = sent;
      assert.strictEqual(sent.length, 1);
      assert.match(
        request?.url ?? "",
        /\/indexes\/test%20index\/namespaces\/test-namespace\/documents\/search$/,
      );
      assert.strictEqual(request?.headers["x-pinecone-api-version"], "2026-10");
      assert.deepInclude(request?.body, { top_k: 3 });
    }).pipe(Effect.provide(layer));
  });

  it.effect("is not needed: without an index the same words go to Discogs", () => {
    const { layer, sent } = scripted(() => json({ results: [found] }), everyConnector, null);
    return Effect.gen(function* () {
      const { byMeaning, releases } = yield* search;
      assert.isFalse(byMeaning);
      assert.strictEqual(releases[0]?.artist, "The Placeholders");
      assert.isFalse(sent.some(isPinecone));
      assert.strictEqual(new URL(sent[0]?.url ?? "").searchParams.get("q"), "quiet piano");
    }).pipe(Effect.provide(layer));
  });

  it.effect("says so when it stands in for a search by facts that failed", () => {
    const { layer } = scripted((request) => (isPinecone(request) ? json({ matches: [] }) : json({}, 429)));
    return Effect.gen(function* () {
      const finds = yield* find({ depth: "wanted", styles: ["Fusion"] });
      assert.isTrue(finds.byMeaning);
      assert.isNull(finds.trouble);
      assert.strictEqual(finds.outage?.reason, "rate-limited");
    }).pipe(Effect.provide(layer));
  });

  it.effect("holds a search to the facts, unless they only describe what is meant", () => {
    const { layer, sent } = scripted(() => json({ matches: [] }));
    const facts = { depth: "deep", styles: ["Dub"], country: "France" } as const;
    return Effect.gen(function* () {
      yield* find(facts);
      yield* find({ ...facts, loose: true });
      assert.deepInclude(sent[0]?.body, { filter: { styles: { $in: ["Dub"] }, country: { $eq: "France" } } });
      assert.notProperty(sent[1]?.body, "filter");
    }).pipe(Effect.provide(layer));
  });
});

const MODEL = "synthetic-model";
const GO_URL = "http://sprite.internal/v1/gateway/custom_api/synthetic-go";

const listing = { "some-plan": { models: {} }, "synthetic-plan": { models: { [MODEL]: {} } } };

const chatRoute = Effect.gen(function* () {
  const console = yield* OpenCodeConsole;
  return yield* console.chatRoute(MODEL);
});

const withList = (list: unknown, models: unknown = listing) => scripted(() => json(models), list);

const reasonFor = (list: unknown, models?: unknown) =>
  Effect.flip(chatRoute).pipe(
    Effect.map(({ reason }) => reason),
    Effect.provide(withList(list, models).layer),
  );

describe("ConnectorGateway", () => {
  it.effect("finds the chat API on the gateway, without showing its URL", () =>
    Effect.gen(function* () {
      const { baseUrl: url, paidBy } = yield* chatRoute;
      assert.strictEqual(paidBy, "balance");
      assert.match(
        Redacted.value(url),
        /^http:\/\/sprite\.internal\/.*\/synthetic-connection\/inference\/openai\/v1$/,
      );
      assert.notInclude(JSON.stringify({ url }), "synthetic-connection");
    }).pipe(Effect.provide(withList(everyConnector).layer)),
  );

  it.effect("prefers the subscription, and never falls back from it to the balance", () =>
    Effect.gen(function* () {
      const go = { ...connection("custom_api", "opencode.ai"), gateway_base_url: `${GO_URL}/` };
      const both = [...everyConnector.connections, go];
      const { baseUrl, paidBy } = yield* chatRoute.pipe(
        Effect.provide(withList({ connections: both }).layer),
      );
      assert.strictEqual(paidBy, "subscription");
      assert.strictEqual(Redacted.value(baseUrl), `${GO_URL}/inference/go/openai/v1`);
      assert.strictEqual(yield* reasonFor({ ...everyConnector, restricted: [go] }), "connector-restricted");
    }),
  );

  it.effect("notices a subscription that is set up after the first request", () => {
    const go = connection("custom_api", "opencode.ai");
    const list = { connections: [...everyConnector.connections] };
    return Effect.gen(function* () {
      assert.strictEqual((yield* chatRoute).paidBy, "balance");
      list.connections.push(go);
      assert.strictEqual((yield* chatRoute).paidBy, "subscription");
    }).pipe(Effect.provide(withList(list).layer));
  });

  it.effect("explains a missing, a restricted and an untrusted connector", () =>
    Effect.gen(function* () {
      const listed = connection("opencode_console", "opencode.ai");
      assert.strictEqual(yield* reasonFor({ connections: [] }), "connector-missing");
      assert.strictEqual(yield* reasonFor({ connections: [], restricted: [listed] }), "connector-restricted");
      const elsewhere = { ...listed, gateway_base_url: "https://elsewhere.example/v1/gateway/x" };
      assert.strictEqual(yield* reasonFor({ connections: [elsewhere] }), "invalid-response");
    }),
  );

  it.effect("explains a model that the Console does not list", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* reasonFor(everyConnector, { "some-plan": { models: {} } }), "model-missing");
    }),
  );

  it.effect("never sends an authorization header", () => {
    const { layer, sent } = withList(everyConnector);
    return Effect.gen(function* () {
      yield* chatRoute;
      assert.strictEqual(sent.length, 1);
      assert.isTrue(sent.every(({ headers }) => headers["authorization"] === undefined));
    }).pipe(Effect.provide(layer));
  });
});

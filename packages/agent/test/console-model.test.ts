import { BunServices } from "@effect/platform-bun";
import { assert, describe, it } from "@effect/vitest";
import { UpstreamUnavailable } from "@picky/contracts";
import { CrateStore, FixtureCatalog, PickyAgent, ServiceInfo } from "@picky/core";
import { DateTime, Effect, FileSystem, Layer, Logger, Redacted } from "effect";
import { SecureRandom } from "effect/crypto";

import { gatewayFetch } from "../src/gateway-fetch.ts";
import { askOnce, CONSOLE_MODEL, layerAgent, makeConsoleModel } from "../src/index.ts";
import { logModelError } from "../src/model-error.ts";

const BASE_URL = "http://sprite.internal/v1/gateway/synthetic/inference/openai/v1";

const World = Layer.mergeAll(
  Layer.succeed(CrateStore, {
    schemaVersion: 1,
    current: Effect.succeed({ sleeve: null, remaining: 0, total: 0 }),
    history: Effect.die("not expected"),
    stock: () => Effect.die("not expected"),
    castVote: () => Effect.die("not expected"),
    undoVote: () => Effect.die("not expected"),
  }),
  FixtureCatalog,
  Layer.succeed(ServiceInfo, {
    version: "test",
    mode: "live",
    startedAt: DateTime.makeUnsafe("2026-01-01T00:00:00Z"),
  }),
);

const events = (...chunks: ReadonlyArray<object>) =>
  new Response(
    [...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`), "data: [DONE]\n\n"].join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

const chunk = (delta: object, finish_reason: string | null = null) => ({
  id: "synthetic",
  object: "chat.completion.chunk",
  model: CONSOLE_MODEL,
  choices: [{ index: 0, delta, finish_reason }],
});

/** Spends its whole allowance on reasoning. */
const onlyReasoning = () =>
  events(chunk({ role: "assistant", reasoning: "Too much thinking" }), chunk({}, "length"));

const usage = {
  id: "synthetic",
  object: "chat.completion.chunk",
  model: CONSOLE_MODEL,
  choices: [],
  usage: { prompt_tokens: 1_000_000, completion_tokens: 0, total_tokens: 1_000_000, cost: 0.15 },
};

interface Sent {
  readonly url: string;
  readonly headers: Headers;
  readonly redirect: RequestInit["redirect"];
  readonly body: Record<string, unknown>;
}

const withModel = <A, E>(
  respond: () => Response,
  body: (sent: ReadonlyArray<Sent>, billed: ReadonlyArray<number>) => Effect.Effect<A, E, PickyAgent>,
  baseUrl: Effect.Effect<Redacted.Redacted, UpstreamUnavailable> = Effect.succeed(Redacted.make(BASE_URL)),
) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const directory = yield* files.makeTempDirectoryScoped({ prefix: "picky-console-" });
    const sent: Array<Sent> = [];
    const billed: Array<number> = [];
    const model = makeConsoleModel({
      baseUrl,
      onBilledCost: (usd) => void billed.push(usd),
      fetch: (url, init) => {
        sent.push({
          url: url.href,
          headers: new Headers(init.headers),
          redirect: init.redirect,
          body: typeof init.body === "string" ? JSON.parse(init.body) : {},
        });
        return Promise.resolve(respond());
      },
    });
    return yield* body(sent, billed).pipe(
      Effect.provide(layerAgent(`${directory}/agent.sqlite`, model).pipe(Layer.provide(World))),
    );
  }).pipe(Effect.provide(BunServices.layer));

const ask = Effect.gen(function* () {
  const agent = yield* PickyAgent;
  return yield* agent.ask("Say hi", "request-0001");
});

describe("the Console model", () => {
  it.live("sends one bounded request through the gateway without a credential", () =>
    withModel(
      () => events(chunk({ role: "assistant", content: "Hi" }), chunk({}, "stop"), usage),
      (sent, billed) =>
        Effect.gen(function* () {
          const { answer, estimatedCostUsd } = yield* ask;
          assert.strictEqual(answer, "Hi");
          assert.closeTo(estimatedCostUsd, 0.15, 1e-9);
          assert.deepStrictEqual(billed, [0.15]);

          const [request] = sent;
          assert(request !== undefined && sent.length === 1);
          assert.strictEqual(request.url, `${BASE_URL}/chat/completions`);
          assert.strictEqual(request.redirect, "error");
          assert.strictEqual(request.body["model"], CONSOLE_MODEL);
          assert.isAtMost(Number(request.body["max_tokens"]), 4096);
          const names = [...request.headers.keys()];
          assert.notInclude(names, "authorization");
          assert.include(names, "x-opencode-session");
          assert.isFalse(names.some((name) => name.startsWith("x-stainless-")));
          assert.strictEqual(request.headers.get("user-agent"), "picky/0.1");
        }),
    ),
  );

  it.live("gives the model its own reasoning back after a tool call, as DeepSeek requires", () => {
    const call = {
      index: 0,
      id: "call-1",
      type: "function",
      function: { name: "openCrate", arguments: "{}" },
    };
    const answers = [
      () =>
        events(
          chunk({ role: "assistant", reasoning: "Look in the crate first." }),
          chunk({ tool_calls: [call] }),
          chunk({}, "tool_calls"),
        ),
      () => events(chunk({ role: "assistant", content: "It is empty." }), chunk({}, "stop")),
    ];
    return withModel(
      () => answers.shift()?.() ?? Response.error(),
      (sent) =>
        Effect.gen(function* () {
          assert.strictEqual((yield* ask).answer, "It is empty.");
          assert.strictEqual(sent.length, 2);
          assert.include(
            JSON.stringify(sent[1]?.body["messages"]),
            '"reasoning_content":"Look in the crate first."',
          );
        }),
    );
  });

  it.live("does not pass off an empty answer as one", () =>
    withModel(onlyReasoning, () =>
      Effect.gen(function* () {
        assert.deepInclude(yield* Effect.flip(ask), { _tag: "AgentFailed", reason: "empty-answer" });
        const model = makeConsoleModel({
          baseUrl: Effect.succeed(Redacted.make(BASE_URL)),
          fetch: () => Promise.resolve(onlyReasoning()),
        });
        const failure = yield* Effect.flip(askOnce(model, "Say hi"));
        assert.deepInclude(failure, { _tag: "AgentFailed", reason: "empty-answer" });
      }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
    ),
  );

  it.live("reports a refused request without retrying it", () =>
    withModel(
      () => Response.json({ error: { message: "free tier" } }, { status: 403 }),
      (sent) =>
        Effect.gen(function* () {
          assert.deepInclude(yield* Effect.flip(ask), { _tag: "AgentFailed", reason: "model-error" });
          assert.strictEqual(sent.length, 1);
        }),
    ),
  );

  it.live("explains a missing connector before it starts a run", () =>
    withModel(
      () => events(),
      (sent) =>
        Effect.gen(function* () {
          assert.deepInclude(yield* Effect.flip(ask), { reason: "connector-missing" });
          assert.strictEqual(sent.length, 0);
        }),
      Effect.fail(new UpstreamUnavailable({ upstream: "OpenCode Console", reason: "connector-missing" })),
    ),
  );
});

describe("askOnce", () => {
  it.effect("names a session, which OpenCode Go requires", () =>
    Effect.gen(function* () {
      const sessions: Array<string | null> = [];
      const model = makeConsoleModel({
        baseUrl: Effect.succeed(Redacted.make(BASE_URL)),
        fetch: (_url, init) => {
          sessions.push(new Headers(init.headers).get("x-opencode-session"));
          return Promise.resolve(
            events(chunk({ role: "assistant", content: "Hi" }), chunk({}, "stop"), usage),
          );
        },
      });
      assert.strictEqual((yield* askOnce(model, "Say hi")).text, "Hi");
      assert.match(sessions[0] ?? "", /^[0-9a-f-]{36}$/);
    }).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );
});

describe("logModelError", () => {
  it.effect("gives the status and its meaning, and nothing the provider wrote", () =>
    Effect.gen(function* () {
      const lines: Array<string> = [];
      const capture = Logger.make(({ message }) => void lines.push(String(message)));
      const logged = (detail: unknown) => logModelError(detail).pipe(Effect.provide(Logger.layer([capture])));
      yield* logged(`402: {"message":"private-marker"} ${BASE_URL}`);
      yield* logged("400 private-marker");
      yield* logged("private-marker 500");
      yield* logged(undefined);
      assert.notInclude(lines.join(), "private-marker");
      assert.include(lines[0], "HTTP 402: the account has no credit");
      assert.include(lines[1], "HTTP 400: the provider rejected the request");
      assert.include(lines[2], "without an HTTP status");
      assert.include(lines[3], "without an HTTP status");
    }),
  );
});

describe("gatewayFetch", () => {
  it.effect("refuses any other host", () =>
    Effect.gen(function* () {
      const guarded = gatewayFetch(() => Promise.resolve(new Response()));
      const refused = yield* Effect.flip(
        Effect.tryPromise({ try: () => guarded("https://elsewhere.example/v1"), catch: String }),
      );
      assert.include(refused, "only allowed through the Sprite gateway");
    }),
  );
});

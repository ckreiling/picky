import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { BunServices } from "@effect/platform-bun";
import { assert, describe, it } from "@effect/vitest";
import {
  Capabilities,
  CrateStore,
  FixtureCatalog,
  fixtureSleeves,
  PickyAgent,
  ServiceInfo,
} from "@picky/core";
import { Context, DateTime, Effect, Exit, Fiber, FileSystem, Layer, Scope } from "effect";

import { type AgentModel, layerAgent, layerDisabledAgent, makeScriptedModel } from "../src/index.ts";
import { toAgentTool } from "../src/tools.ts";

const [first] = fixtureSleeves;
assert(first !== undefined);

/** Only reading is allowed here. A vote from the agent would end the test. */
const readOnlyStore = CrateStore.of({
  schemaVersion: 1,
  current: Effect.succeed({ sleeve: first, remaining: 6, total: 6 }),
  history: Effect.die("not expected"),
  stock: () => Effect.die("not expected"),
  castVote: () => Effect.die("not expected"),
  undoVote: () => Effect.die("not expected"),
});

const World = Layer.mergeAll(
  Layer.succeed(CrateStore, readOnlyStore),
  FixtureCatalog,
  Layer.succeed(ServiceInfo, {
    version: "test",
    mode: "fixture",
    startedAt: DateTime.makeUnsafe("2026-01-01T00:00:00Z"),
  }),
);

const temporaryFile = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  return `${yield* files.makeTempDirectoryScoped({ prefix: "picky-agent-" })}/agent.sqlite`;
});

/** Starts the agent and returns how to stop it, like a service that restarts. */
const start = Effect.fnUntraced(function* (filename: string, model: AgentModel) {
  const scope = yield* Scope.make();
  const services = yield* Layer.buildWithScope(layerAgent(filename, model).pipe(Layer.provide(World)), scope);
  return { agent: Context.get(services, PickyAgent), stop: Scope.close(scope, Exit.void) };
});

/** A model that never answers, until its request is cancelled. */
const makeSilentModel = (): AgentModel & { readonly requests: () => number } => {
  const faux = fauxProvider({ provider: "picky-silent", models: [{ id: "silent" }] });
  const silence = (_: unknown, options: { readonly signal?: AbortSignal } | undefined) => {
    faux.appendResponses([silence]);
    const { promise, resolve } = Promise.withResolvers<ReturnType<typeof fauxAssistantMessage>>();
    options?.signal?.addEventListener("abort", () =>
      resolve(fauxAssistantMessage("", { stopReason: "aborted" })),
    );
    return promise;
  };
  faux.setResponses([silence]);
  return {
    inference: "scripted",
    provider: faux.provider,
    model: faux.getModel(),
    ready: Effect.void,
    requests: () => faux.state.callCount,
  };
};

const until = (condition: () => boolean) =>
  Effect.sleep("10 millis").pipe(Effect.repeat({ until: () => condition() }), Effect.timeout("5 seconds"));

describe("PickyAgent", () => {
  it.live("answers through a real tool call, and keeps the conversation across a restart", () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile;
      const model = makeScriptedModel();
      const before = yield* start(filename, model);
      const answer = yield* before.agent.ask("What is next?", "request-0001");
      assert.include(answer.answer, first.release.title);
      assert.strictEqual(answer.estimatedCostUsd, 0);
      assert.strictEqual(model.requests(), 2);
      yield* before.stop;

      const restarted = makeScriptedModel();
      const after = yield* start(filename, restarted);
      // The stored answer comes back, so a retry after a lost reply is free.
      assert.deepStrictEqual(yield* after.agent.ask("What is next?", "request-0001"), answer);
      assert.strictEqual(restarted.requests(), 0);
      yield* after.stop;
    }).pipe(Effect.provide(BunServices.layer)),
  );

  it.live("takes one question at a time, and stops the run when the asker leaves", () =>
    Effect.gen(function* () {
      const model = makeSilentModel();
      const { agent, stop } = yield* start(yield* temporaryFile, model);
      const asking = yield* Effect.forkChild(agent.ask("Are you there?", "request-0001"));
      yield* until(() => model.requests() === 1);
      assert.strictEqual((yield* Effect.flip(agent.ask("Me too", "request-0002")))._tag, "AgentBusy");
      yield* Fiber.interrupt(asking);

      // The conversation is free again, and nothing retried the cancelled request.
      const next = yield* Effect.forkChild(agent.ask("And now?", "request-0003"));
      yield* until(() => model.requests() === 2);
      yield* Fiber.interrupt(next);
      yield* stop;
    }).pipe(Effect.provide(BunServices.layer)),
  );

  it.live("drops an unfinished run on the next start instead of resuming it", () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile;
      const silent = makeSilentModel();
      const before = yield* start(filename, silent);
      const asking = yield* Effect.forkChild(Effect.exit(before.agent.ask("Are you there?", "request-0001")));
      yield* until(() => silent.requests() === 1);
      yield* before.stop;
      assert.isTrue(Exit.isFailure(yield* Fiber.join(asking)));

      const model = makeSilentModel();
      const after = yield* start(filename, model);
      const failure = yield* Effect.flip(after.agent.ask("Are you there?", "request-0001"));
      assert.deepInclude(failure, { _tag: "AgentFailed", reason: "interrupted" });
      assert.strictEqual(model.requests(), 0);
      yield* after.stop;
    }).pipe(Effect.provide(BunServices.layer)),
  );

  it.effect("says that paid inference is off", () =>
    Effect.gen(function* () {
      const agent = yield* PickyAgent;
      assert.strictEqual((yield* Effect.flip(agent.ask("Hi", "request-0001")))._tag, "InferenceDisabled");
    }).pipe(Effect.provide(layerDisabledAgent("any-model"))),
  );
});

describe("toAgentTool", () => {
  it.effect("does not accept a capability that is not for the agent", () =>
    Effect.gen(function* () {
      const services = yield* Effect.context<CrateStore>();
      // @ts-expect-error castVote does not list the agent surface.
      assert.isDefined(toAgentTool(Capabilities.castVote, services));
      // @ts-expect-error undoVote does not list the agent surface.
      assert.isDefined(toAgentTool(Capabilities.undoVote, services));
    }).pipe(Effect.provide(World)),
  );
});

import { DatabaseSync } from "node:sqlite";

import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { BunServices } from "@effect/platform-bun";
import { assert, describe, it } from "@effect/vitest";
import { vi } from "vitest";
import { UpstreamUnavailable } from "@picky/contracts";
import {
  Capabilities,
  type CrateStore,
  type Digger,
  fixtureSleeves,
  ListenerStore,
  PickyAgent,
} from "@picky/core";
import { Context, Effect, Exit, Fiber, FileSystem, Layer, Option, Scope } from "effect";

import { type AgentModel, layerAgent, layerDisabledAgent, makeScriptedModel } from "../src/index.ts";
import { readCurrentTaste, toAgentTool } from "../src/tools.ts";
import { layerWorld } from "./world.ts";

const [first] = fixtureSleeves;
assert(first !== undefined);

const World = layerWorld("fixture", first);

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

/** Tokens. Small, so that a test can fill it. */
const WINDOW = 60_000;

/** A model that never answers, until its request is cancelled. */
const makeSilentModel = (): AgentModel & { readonly requests: () => number } => {
  const faux = fauxProvider({ provider: "picky-silent", models: [{ id: "silent", contextWindow: WINDOW }] });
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

/** A model that answers every question with a word. */
const makeTalkingModel = (): AgentModel & { readonly requests: () => number } => {
  const faux = fauxProvider({ provider: "picky-silent", models: [{ id: "silent", contextWindow: WINDOW }] });
  const answer = () => {
    faux.appendResponses([answer]);
    return fauxAssistantMessage("Yes.");
  };
  faux.setResponses([answer]);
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
      const ready = Effect.fail(
        new UpstreamUnavailable({ upstream: "OpenCode Go", reason: "gateway-unreachable" }),
      );
      const after = yield* start(filename, { ...restarted, ready });
      // The stored answer comes back, so a retry after a lost reply is free and needs no connector.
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

  it.live("keeps a run going when someone who repeated its request, or an earlier one, leaves", () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile;
      const talking = yield* start(filename, makeTalkingModel());
      yield* talking.agent.ask("Are you there?", "request-0001");
      yield* talking.stop;

      const model = makeSilentModel();
      const { agent, stop } = yield* start(filename, model);
      const asking = yield* Effect.forkChild(agent.ask("And now?", "request-0002"));
      yield* until(() => model.requests() === 1);
      for (const repeated of ["request-0002", "request-0001"]) {
        const other = yield* Effect.forkChild(Effect.flip(agent.ask("And now?", repeated)));
        yield* Effect.sleep("20 millis");
        yield* Fiber.interrupt(other);
      }
      assert.isUndefined(asking.pollUnsafe());
      yield* Fiber.interrupt(asking);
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

  it.live("never summarizes a long conversation in the background, nor after a restart", () =>
    Effect.gen(function* () {
      const filename = yield* temporaryFile;
      // Three of these pass the size where a background summary would start. A fourth needs one at once.
      const long = "record ".repeat(6_800);
      const talking = makeTalkingModel();
      const before = yield* start(filename, talking);
      for (const id of [1, 2, 3]) yield* before.agent.ask(long, `request-000${id}`);
      yield* Effect.sleep("200 millis");
      assert.strictEqual(talking.requests(), 3);
      yield* before.stop;

      const silent = makeSilentModel();
      const during = yield* start(filename, silent);
      const asking = yield* Effect.forkChild(Effect.exit(during.agent.ask(long, "request-0004")));
      yield* until(() => silent.requests() === 1);
      yield* during.stop;
      yield* Fiber.join(asking);

      const idle = makeTalkingModel();
      const after = yield* start(filename, idle);
      yield* Effect.sleep("200 millis");
      assert.strictEqual(idle.requests(), 0);
      yield* after.stop;
    }).pipe(Effect.provide(BunServices.layer)),
  );

  it.live("leaves no run behind, whenever the asker leaves", () =>
    Effect.gen(function* () {
      const { agent, stop } = yield* start(yield* temporaryFile, makeSilentModel());
      const ask = (id: number) => agent.ask("Are you there?", `request-${id}`);
      // Storing the question takes some steps of the event loop. Leave after each of them.
      for (const steps of Array.from({ length: 60 }, (_, index) => index * 3)) {
        const asking = yield* Effect.forkChild(ask(steps), { startImmediately: true });
        for (const _ of Array.from({ length: steps })) yield* Effect.promise(() => Promise.resolve());
        yield* Fiber.interrupt(asking);
        const next = yield* ask(1_000 + steps).pipe(Effect.timeoutOption("5 millis"));
        // A run left behind would have answered AgentBusy. This one waited for the model.
        assert.isTrue(Option.isNone(next), `after ${steps} steps`);
      }
      yield* stop;
    }).pipe(Effect.provide(BunServices.layer)),
  );

  it.live("closes its database when it is stopped while it starts", () =>
    Effect.gen(function* () {
      // Bun keeps a closed file's handle until it collects garbage, so this watches the calls instead.
      const used = vi.spyOn(DatabaseSync.prototype, "exec");
      const closed = vi.spyOn(DatabaseSync.prototype, "close");
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.restoreAllMocks()));
      const filename = yield* temporaryFile;

      for (const steps of Array.from({ length: 40 }, (_, index) => index)) {
        const scope = yield* Scope.make();
        const starting = yield* Effect.forkChild(
          Layer.buildWithScope(layerAgent(filename, makeSilentModel()).pipe(Layer.provide(World)), scope),
          { startImmediately: true },
        );
        for (const _ of Array.from({ length: steps })) yield* Effect.promise(() => Promise.resolve());
        yield* Fiber.interrupt(starting);
        yield* Scope.close(scope, Exit.void);
        // Whatever was still on its way gets the time to show itself.
        yield* Effect.sleep("5 millis");
        assert.isAbove(used.mock.contexts.length, 0);
        for (const database of used.mock.contexts) {
          assert.isTrue(closed.mock.contexts.includes(database), `after ${steps} steps`);
        }
      }
    }).pipe(Effect.provide(BunServices.layer)),
  );

  it.effect("says that paid inference is off", () =>
    Effect.gen(function* () {
      const agent = yield* PickyAgent;
      assert.strictEqual((yield* Effect.flip(agent.ask("Hi", "request-0001")))._tag, "InferenceDisabled");
    }).pipe(Effect.provide(layerDisabledAgent("any-model"))),
  );
});

describe("readCurrentTaste", () => {
  it.effect("keeps directions the listener left behind from the model", () =>
    Effect.gen(function* () {
      const listeners = yield* ListenerStore;
      const left = Effect.succeed([{ text: "something private", scope: "lasting" as const }]);
      const read = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(Effect.provideService(ListenerStore, { ...listeners, earlierDirections: left }));
      assert.strictEqual((yield* read(Capabilities.readTaste.run({}))).earlier.length, 1);
      assert.deepStrictEqual((yield* read(readCurrentTaste.run({}))).earlier, []);
    }).pipe(Effect.provide(World)),
  );
});

describe("toAgentTool", () => {
  it.effect("does not accept a capability that is not for the agent", () =>
    Effect.gen(function* () {
      const services = yield* Effect.context<CrateStore | Digger>();
      // @ts-expect-error castVote does not list the agent surface.
      assert.isDefined(toAgentTool(Capabilities.castVote, services));
      // @ts-expect-error undoVote does not list the agent surface.
      assert.isDefined(toAgentTool(Capabilities.undoVote, services));
    }).pipe(Effect.provide(World)),
  );
});

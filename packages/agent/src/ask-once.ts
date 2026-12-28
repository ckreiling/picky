import { createModels } from "@earendil-works/pi-ai/models";
import { AgentFailed } from "@picky/contracts";
import { Clock, Effect } from "effect";
import { SecureRandom } from "effect/crypto";

import type { AgentModel } from "./model.ts";
import { logModelError } from "./model-error.ts";

/** Sends one small prompt outside the agent's conversation, to test a model by hand. */
export const askOnce = Effect.fn("askOnce")(function* (
  { model, provider, ready }: AgentModel,
  prompt: string,
) {
  yield* ready;
  const models = createModels();
  models.setProvider(provider);
  const timestamp = yield* Clock.currentTimeMillis;
  const random = yield* SecureRandom.SecureRandom;
  const sessionId = yield* random.uuidV4();
  const answer = yield* Effect.tryPromise({
    try: (signal) =>
      models.completeSimple(
        model,
        { messages: [{ role: "user", content: prompt, timestamp }] },
        {
          signal,
          sessionId,
          reasoning: "low",
          maxTokens: 256,
          maxRetries: 0,
          timeoutMs: 30_000,
          identity: { attribution: null },
        },
      ),
    catch: () => new AgentFailed({ reason: "model-error" }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: "45 seconds",
      orElse: () => Effect.fail(new AgentFailed({ reason: "timeout" })),
    }),
  );
  if (answer.stopReason === "error" || answer.stopReason === "aborted") {
    yield* logModelError(answer.errorMessage);
    return yield* new AgentFailed({ reason: "model-error" });
  }
  const text = answer.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  if (text.trim() === "") return yield* new AgentFailed({ reason: "empty-answer" });
  return { text, estimatedCostUsd: answer.usage.cost.total };
});

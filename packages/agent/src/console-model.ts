import { createProvider } from "@earendil-works/pi-ai/models";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { Model, ProviderStreams, SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { UpstreamUnavailable } from "@picky/contracts";
import { Effect, Option, Redacted, Schema } from "effect";

import { gatewayFetch, type FetchLike } from "./gateway-fetch.ts";
import type { AgentModel } from "./model.ts";

export const CONSOLE_MODEL = "deepseek-v4.1-flash";

/** The most one response may cost in output, reasoning included. */
const MAX_OUTPUT_TOKENS = 4096;

// The model accepts more. A smaller window makes the agent summarize early, so
// a long conversation cannot make every later question expensive.
const CONTEXT_WINDOW = 128_000;

const model: Model<"openai-completions"> = {
  id: CONSOLE_MODEL,
  name: "DeepSeek V4.1 Flash",
  api: "openai-completions",
  // The client library knows this id. With it, reasoning goes back to the model
  // in the field DeepSeek expects after a tool call. It fits both routes.
  provider: "opencode-go",
  // The real one is found through the gateway for each request.
  baseUrl: "",
  input: ["text"],
  reasoning: true,
  contextWindow: CONTEXT_WINDOW,
  maxTokens: MAX_OUTPUT_TOKENS,
  // US dollars for a million tokens, as the Console listed them in December 2026.
  // On weekdays it charges double from 01:00 to 04:00 and 06:00 to 10:00 UTC, so
  // an estimate made then is half the bill.
  cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
  compat: {
    supportsStore: false,
    supportsDeveloperRole: false,
    maxTokensField: "max_tokens",
    // DeepSeek rejects a tool result when the reasoning before it is missing.
    requiresReasoningContentOnAssistantMessages: true,
    thinkingFormat: "deepseek",
  },
};

const BilledUsage = Schema.Struct({ usage: Schema.Struct({ cost: Schema.Finite }) });
const readBilledUsage = Schema.decodeUnknownOption(BilledUsage);

export interface ConsoleModelOptions {
  readonly baseUrl: Effect.Effect<Redacted.Redacted, UpstreamUnavailable>;
  readonly fetch: FetchLike;
  /** Called with the cost in US dollars whenever the provider reports one. */
  readonly onBilledCost?: (usd: number) => void;
}

/** The paid model, reached through the Sprite gateway without any credential. */
export const makeConsoleModel = (options: ConsoleModelOptions): AgentModel => {
  const completions = openAICompletionsApi();
  const bounded = (given: SimpleStreamOptions | undefined): SimpleStreamOptions => ({
    ...given,
    maxTokens: Math.min(given?.maxTokens ?? MAX_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS),
    // OpenCode Go refuses a request without this random id. It routes a conversation by it.
    headers: { ...given?.headers, ...(given?.sessionId && { "x-opencode-session": given.sessionId }) },
    fetch: gatewayFetch(options.fetch),
    onProviderStreamEvent: (event) => {
      Option.map(readBilledUsage(event), ({ usage }) => options.onBilledCost?.(usage.cost));
    },
  });
  const api: ProviderStreams = {
    stream: (target, context, given) => completions.stream(target, context, bounded(given)),
    streamSimple: (target, context, given) => completions.streamSimple(target, context, bounded(given)),
  };
  return {
    inference: "paid",
    model,
    ready: Effect.asVoid(options.baseUrl),
    provider: createProvider({
      id: model.provider,
      name: "OpenCode Console",
      models: [model],
      api,
      auth: {
        apiKey: {
          name: "Sprite connector gateway",
          resolve: ({ signal }) =>
            Effect.runPromise(
              options.baseUrl.pipe(
                Effect.map((url) => ({
                  auth: {
                    baseUrl: Redacted.value(url),
                    // The client insists on a key. The gateway fetch drops it.
                    apiKey: "unused",
                  },
                })),
              ),
              { signal },
            ),
        },
      },
    }),
  };
};

import { Effect } from "effect";

const MAX_LENGTH = 300;

/**
 * Logs why the provider failed, for whoever runs the service. Addresses are
 * removed first, because the gateway's hold a connection id. Callers only ever
 * see the typed failure.
 */
export const logModelError = (detail: unknown) => {
  const text = typeof detail === "string" ? detail : "no detail given";
  return Effect.logWarning(
    `The model request failed: ${text.replaceAll(/https?:\/\/\S+/g, "<url>").slice(0, MAX_LENGTH)}`,
  );
};

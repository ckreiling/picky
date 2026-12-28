import { Effect } from "effect";

const meaning = (status: number) => {
  switch (status) {
    case 401:
    case 403:
      return "the provider refused access";
    case 402:
      return "the account has no credit for this model";
    case 404:
      return "the provider does not know this model or address";
    case 429:
      return "the provider is rate limiting requests";
    default:
      return status >= 500 ? "the provider failed" : "the provider rejected the request";
  }
};

/**
 * Logs why a model request failed, for whoever runs the service.
 *
 * The provider's own words are left out: they can repeat the conversation or
 * the connector's address. Only the HTTP status they start with is used.
 */
export const logModelError = (detail: unknown) => {
  const status =
    typeof detail === "string" ? /^(?<status>[45]\d\d)\b/.exec(detail)?.groups?.["status"] : undefined;
  return Effect.logWarning(
    status === undefined
      ? "The model request failed without an HTTP status: the connection broke, it timed out, or the answer was unusable"
      : `The model request failed with HTTP ${status}: ${meaning(Number(status))}`,
  );
};

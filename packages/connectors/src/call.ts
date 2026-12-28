import type { UnavailableReason } from "@picky/contracts";
import { Cause, Clock, Effect, Schedule, type Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

const USER_AGENT = "picky/0.1";

/** Why a call failed, without the original error: that one holds the connector URL. */
export interface CallFailure {
  readonly reason: UnavailableReason;
  /** The HTTP status, when the upstream answered with a failing one. */
  readonly status?: number;
}

const statusReason = (status: number): UnavailableReason => {
  if (status === 429) return "rate-limited";
  return status >= 500 ? "upstream-failed" : "rejected";
};

const failureOf = ({ reason }: HttpClientError.HttpClientError): CallFailure => {
  switch (reason._tag) {
    case "StatusCodeError":
      return { reason: statusReason(reason.response.status), status: reason.response.status };
    case "DecodeError":
    case "EmptyBodyError":
      return { reason: "invalid-response" };
    default:
      return { reason: Cause.isTimeoutError(reason.cause) ? "timeout" : "upstream-failed" };
  }
};

/** Refused for sending too much, without a word on how long that lasts. */
const isOpenEnded = (outcome: unknown) =>
  HttpClientError.isHttpClientError(outcome) &&
  outcome.reason._tag === "StatusCodeError" &&
  outcome.reason.response.status === 429 &&
  outcome.reason.response.headers["retry-after"] === undefined;

/** Who may send a request, and when. */
export interface Turns {
  /** Makes a request wait for its turn. */
  readonly inTurn: <A, E, R>(self: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** Takes how many requests the upstream had counted lately when it got one of this time, whoever sent them. */
  readonly learn: (used: number, sentAt: number) => Effect.Effect<void>;
}

const atOnce: Turns = { inTurn: (self) => self, learn: () => Effect.void };

/** Discogs says with every answer how many requests it counted in the last minute. */
const USED = "x-discogs-ratelimit-used";

/**
 * Sends one read to a connector and decodes the answer.
 *
 * Every connector shares its limits: ten seconds an attempt, twenty-five in
 * all, two retries. A rate limit is only waited out when the upstream says that
 * it is short, because every refused request counts as well. Only call it with
 * requests that are safe to repeat. Every attempt takes a turn. The wait for
 * the first one is not part of the limits.
 */
export const call = <S extends Schema.Constraint & { readonly DecodingServices: never }>(
  http: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest,
  answer: S,
  { inTurn, learn }: Turns = atOnce,
): Effect.Effect<S["Type"], CallFailure> => {
  let attempts = 0;
  const client = http.pipe(
    HttpClient.transform((attempt) =>
      Effect.flatMap(Clock.currentTimeMillis, (sentAt) =>
        Effect.tap(attempt, ({ headers }) => {
          const used = Number.parseInt(headers[USED] ?? "", 10);
          return Number.isNaN(used) ? Effect.void : learn(used, sentAt);
        }),
      ),
    ),
    HttpClient.filterStatusOk,
    HttpClient.timeout("10 seconds"),
    HttpClient.transform((attempt) =>
      Effect.suspend(() => {
        attempts += 1;
        return attempts === 1 ? attempt : inTurn(attempt);
      }),
    ),
    HttpClient.retryTransient({
      times: 2,
      schedule: Schedule.exponential("200 millis").pipe(
        Schedule.jittered,
        Schedule.while(HttpClient.retryAfterAtMost("5 seconds")),
        Schedule.while(({ input }) => !isOpenEnded(input)),
      ),
    }),
  );
  return request.pipe(
    HttpClientRequest.acceptJson,
    HttpClientRequest.setHeader("user-agent", USER_AGENT),
    client.execute,
    Effect.flatMap(HttpClientResponse.schemaBodyJson(answer)),
    Effect.timeout("25 seconds"),
    Effect.catchTags({
      HttpClientError: (error) => Effect.fail(failureOf(error)),
      SchemaError: () => Effect.fail<CallFailure>({ reason: "invalid-response" }),
      TimeoutError: () => Effect.fail<CallFailure>({ reason: "timeout" }),
    }),
    // A redirect would carry the request away from the gateway.
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    // Spans and trace headers would record the connector URL.
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    inTurn,
  );
};

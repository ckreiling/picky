import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

import { fetchWithin } from "../src/services/api.ts";

/** Answers at once, but never sends the end of the body. */
const HangingServer = Layer.succeed(
  FetchHttpClient.Fetch,
  Object.assign(
    (_input: Request | URL | string, init: RequestInit = {}) =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start: (controller) => {
              controller.enqueue(new TextEncoder().encode("{"));
              init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
            },
          }),
        ),
      ),
    { preconnect: () => undefined },
  ),
);

describe("fetchWithin", () => {
  it.live("ends a call whose answer never finishes", () =>
    Effect.gen(function* () {
      const response = yield* HttpClient.get("http://picky.test/");
      const failure = yield* Effect.flip(response.text);
      assert.strictEqual(failure._tag, "HttpClientError");
    }).pipe(
      Effect.timeout("5 seconds"),
      Effect.provide(
        FetchHttpClient.layer.pipe(Layer.provide(fetchWithin(50)), Layer.provide(HangingServer)),
      ),
    ),
  );
});

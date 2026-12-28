import { UpstreamUnavailable } from "@picky/contracts";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { call } from "./call.ts";
import { ConnectorGateway } from "./gateway.ts";

/** Go requests count against the owner's subscription. The others are billed to a balance. */
const GO_CHAT_PATH = "/inference/go/openai/v1";
const BALANCE_CHAT_PATH = "/inference/openai/v1";

export interface ChatRoute {
  readonly paidBy: "balance" | "subscription";
  /** The base URL of an OpenAI-compatible API. */
  readonly baseUrl: Redacted.Redacted;
}

/** The Console groups models by plan. Only the ids matter here. */
const ConsoleCatalog = Schema.Record(
  Schema.String,
  Schema.Struct({ models: Schema.Record(Schema.String, Schema.Unknown) }),
);

const unavailable = (reason: UpstreamUnavailable["reason"]) =>
  new UpstreamUnavailable({ upstream: "OpenCode Console", reason });

/** OpenCode, the way to a paid model. Everything here is free to call. */
export class OpenCodeConsole extends Context.Service<
  OpenCodeConsole,
  {
    /**
     * Where to send chat requests for this model. The subscription is used when
     * its connector is set up. A subscription connector that is set up but fails
     * is an error, so a fault never moves the cost to the balance.
     */
    chatRoute(model: string): Effect.Effect<ChatRoute, UpstreamUnavailable>;
  }
>()("@picky/connectors/OpenCodeConsole") {
  static readonly layer = Layer.effect(
    OpenCodeConsole,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const gateway = yield* ConnectorGateway;
      const base = gateway.baseUrl("OpenCode Console").pipe(Effect.map(Redacted.value));
      const catalog = yield* base.pipe(
        Effect.flatMap((url) =>
          call(http, HttpClientRequest.get(`${url}/console/api/v1/models`), ConsoleCatalog).pipe(
            Effect.mapError(({ reason }) => unavailable(reason)),
          ),
        ),
        Effect.cachedWithTTL((exit) => (exit._tag === "Success" ? "10 minutes" : 0)),
      );
      return OpenCodeConsole.of({
        chatRoute: Effect.fnUntraced(function* (model) {
          const go = yield* gateway.baseUrl("OpenCode Go").pipe(
            Effect.asSome,
            Effect.catchIf(
              ({ reason }) => reason === "connector-missing",
              () => Effect.succeedNone,
            ),
          );
          if (Option.isSome(go)) {
            const baseUrl = Redacted.make(`${Redacted.value(go.value)}${GO_CHAT_PATH}`);
            return { paidBy: "subscription" as const, baseUrl };
          }
          const plans = Object.values(yield* catalog);
          if (!plans.some(({ models }) => Object.hasOwn(models, model))) {
            return yield* unavailable("model-missing");
          }
          return {
            paidBy: "balance" as const,
            baseUrl: Redacted.make(`${yield* base}${BALANCE_CHAT_PATH}`),
          };
        }),
      });
    }),
  );
}

import { UpstreamUnavailable } from "@picky/contracts";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { call } from "./call.ts";
import { ConnectorGateway } from "./gateway.ts";

export interface ChatRoute {
  /** Who pays: the owner's OpenCode Go subscription, or a balance that each request is billed to. */
  readonly paidBy: "balance" | "subscription";
  /** The base URL of an OpenAI-compatible API. */
  readonly baseUrl: Redacted.Redacted;
}

/** The Console groups models by plan. Only the ids matter here. */
const ConsoleCatalog = Schema.Record(
  Schema.String,
  Schema.Struct({ models: Schema.Record(Schema.String, Schema.Unknown) }),
);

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

      /** Checks that the connector works and lists the model, then says where to send requests. */
      const makeRoute = Effect.fnUntraced(function* (
        upstream: "OpenCode Console" | "OpenCode Go",
        paidBy: ChatRoute["paidBy"],
        path: string,
      ) {
        const base = gateway.baseUrl(upstream).pipe(Effect.map(Redacted.value));
        const models = yield* base.pipe(
          Effect.flatMap((url) =>
            call(http, HttpClientRequest.get(`${url}/console/api/v1/models`), ConsoleCatalog).pipe(
              Effect.mapError(({ reason }) => new UpstreamUnavailable({ upstream, reason })),
            ),
          ),
          Effect.map((plans) => new Set(Object.values(plans).flatMap((plan) => Object.keys(plan.models)))),
          Effect.cachedWithTTL((exit) => (exit._tag === "Success" ? "10 minutes" : 0)),
        );
        return Effect.fnUntraced(function* (model: string) {
          const url = yield* base;
          if (!(yield* models).has(model)) {
            return yield* new UpstreamUnavailable({ upstream, reason: "model-missing" });
          }
          return { paidBy, baseUrl: Redacted.make(`${url}${path}`) };
        });
      });

      const subscription = yield* makeRoute("OpenCode Go", "subscription", "/inference/go/openai/v1");
      const balance = yield* makeRoute("OpenCode Console", "balance", "/inference/openai/v1");
      return OpenCodeConsole.of({
        chatRoute: (model) =>
          subscription(model).pipe(
            Effect.catchIf(
              ({ reason }) => reason === "connector-missing",
              () => balance(model),
            ),
          ),
      });
    }),
  );
}

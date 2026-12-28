import { BunHttpServer } from "@effect/platform-bun";
import {
  CONSOLE_MODEL,
  layerAgent,
  layerDisabledAgent,
  makeConsoleModel,
  makeScriptedModel,
} from "@picky/agent";
import { type CatalogLocation, ConnectorGateway, layerLiveCatalog, OpenCodeConsole } from "@picky/connectors";
import type { Mode } from "@picky/contracts";
import { CrateStore, DiggerLayer, FixtureCatalog, fixturePicks, ServiceInfo } from "@picky/core";
import { holdDataDirectory, layerCrateDatabase } from "@picky/storage";
import { Cause, DateTime, Effect, FileSystem, Layer, Schema } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/http";

import { layerRoutes } from "./http.ts";
import { type Address, pageUrl } from "./settings.ts";
import { VERSION } from "./version.ts";
import { WEB_ROOT } from "./web-root.ts";

export class WebAppNotBuilt extends Schema.TaggedError<WebAppNotBuilt, { readonly brand: unique symbol }>()(
  "WebAppNotBuilt",
  {},
) {
  override get message() {
    return "The web app is not built. Run `bun run build`, or use `bun start`, which builds it first.";
  }
}

export class CannotListen extends Schema.TaggedError<CannotListen, { readonly brand: unique symbol }>()(
  "CannotListen",
  { host: Schema.String, port: Schema.Int },
) {
  override get message() {
    return `Picky cannot listen on ${this.host} port ${this.port}. Another program may be using it; choose another --port.`;
  }
}

/** Bun throws when the address is taken. This makes that an ordinary failure. */
const layerServer = ({ host, port }: Address) => {
  const server = BunHttpServer.layer({ hostname: host, port, gracefulShutdownTimeout: "5 seconds" });
  return server.pipe(
    Layer.catchCause((cause) => {
      const refused: Effect.Effect<typeof server, CannotListen> = Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.fail(new CannotListen({ host, port }));
      return Layer.unwrap(refused);
    }),
  );
};

export interface ServiceOptions extends Address {
  readonly mode: Mode;
  readonly directory: string;
  readonly catalog: CatalogLocation | undefined;
  readonly allowPaidInference: boolean;
  /** Where the built web app is. Tests point it at a small stand-in. */
  readonly webRoot?: string;
  /** What live mode sends requests with. Tests answer them here instead of on the network. */
  readonly fetch?: typeof fetch;
}

/** Creates the private data directory and holds it, so one service writes to it. */
const layerDataDirectory = (directory: string) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      yield* files.makeDirectory(directory, { recursive: true, mode: 0o700 });
      yield* holdDataDirectory(directory);
    }),
  );

/** Puts the invented records in the crate. Records already there are kept. */
const FixtureStock = Layer.effectDiscard(
  Effect.gen(function* () {
    const store = yield* CrateStore;
    yield* store.stock(fixturePicks);
  }),
);

const layerConnectors = (send: typeof fetch | undefined) =>
  OpenCodeConsole.layer.pipe(
    Layer.provideMerge(ConnectorGateway.layer),
    // A client of its own. A shared one keeps whichever `fetch` it was first built with.
    Layer.provideMerge(Layer.fresh(FetchHttpClient.layer)),
    Layer.provideMerge(send === undefined ? Layer.empty : Layer.succeed(FetchHttpClient.Fetch, send)),
  );

const PaidModel = Effect.gen(function* () {
  const console = yield* OpenCodeConsole;
  const send = yield* FetchHttpClient.Fetch;
  return makeConsoleModel({
    baseUrl: console.chatRoute(CONSOLE_MODEL).pipe(Effect.map(({ baseUrl }) => baseUrl)),
    fetch: (url, init) => send(url, init),
  });
});

/** The parts that differ between modes. Nothing else asks which mode it is. */
const layerMode = ({ allowPaidInference, catalog, directory, fetch: send, mode }: ServiceOptions) => {
  const conversation = `${directory}/agent.sqlite`;
  if (mode === "fixture") {
    return layerAgent(conversation, makeScriptedModel()).pipe(
      Layer.provideMerge(DiggerLayer),
      Layer.provideMerge(FixtureCatalog),
      // First, so the crate opens with the records that every fixture service has.
      Layer.provideMerge(FixtureStock),
    );
  }
  const agent = allowPaidInference
    ? Layer.unwrap(PaidModel.pipe(Effect.map((model) => layerAgent(conversation, model))))
    : layerDisabledAgent(CONSOLE_MODEL);
  return agent.pipe(
    Layer.provideMerge(DiggerLayer),
    Layer.provideMerge(layerLiveCatalog(catalog)),
    Layer.provide(layerConnectors(send)),
  );
};

/**
 * The whole service as one layer. Closing it stops the HTTP server first, then
 * the agent, then the database, and frees the data directory last.
 */
export const layerService = (options: ServiceOptions) => {
  const webRoot = options.webRoot ?? WEB_ROOT;
  const info = Layer.effect(
    ServiceInfo,
    DateTime.now.pipe(Effect.map((startedAt) => ({ version: VERSION, mode: options.mode, startedAt }))),
  );
  const WebApp = Layer.effectDiscard(
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      if (!(yield* files.exists(`${webRoot}/index.html`))) return yield* new WebAppNotBuilt();
    }),
  );
  const search =
    options.mode === "fixture"
      ? "The records are invented"
      : options.catalog === undefined
        ? "It searches Discogs"
        : "It searches Discogs by fact and Pinecone by meaning";
  const Ready = Layer.effectDiscard(
    Effect.logInfo(`Picky ${VERSION} is running in ${options.mode} mode at ${pageUrl(options)}. ${search}`),
  );
  return Ready.pipe(
    Layer.provideMerge(
      HttpRouter.serve(layerRoutes(webRoot), { disableListenLog: true, disableLogger: true }),
    ),
    Layer.provide(layerServer(options)),
    Layer.provide(layerMode(options)),
    Layer.provide(info),
    Layer.provide(layerCrateDatabase(`${options.directory}/picky.sqlite`)),
    Layer.provide(layerDataDirectory(options.directory)),
    Layer.provide(WebApp),
  );
};

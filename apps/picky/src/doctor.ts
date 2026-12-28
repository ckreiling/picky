import { askOnce, CONSOLE_MODEL, makeConsoleModel } from "@picky/agent";
import { ConnectorGateway, layerLiveCatalog, OpenCodeConsole } from "@picky/connectors";
import type { CatalogLocation } from "@picky/connectors";
import { ReleaseId } from "@picky/contracts";
import { ReleaseCatalog } from "@picky/core";
import { Console, Effect, FileSystem, Layer, Schema } from "effect";
import { FetchHttpClient } from "effect/http";

import { callService } from "./client.ts";
import { configFilePath } from "./config-file.ts";
import { WEB_ROOT } from "./web-root.ts";

export class ChecksFailed extends Schema.TaggedError<ChecksFailed, { readonly brand: unique symbol }>()(
  "ChecksFailed",
  { count: Schema.Int },
) {
  override get message() {
    return `${this.count} ${this.count === 1 ? "check" : "checks"} failed`;
  }
}

/** Runs one check, prints its line and says whether it passed. */
const check = <E extends { readonly message: string }, R>(name: string, run: Effect.Effect<string, E, R>) =>
  run.pipe(
    Effect.matchEffect({
      onSuccess: (detail) => Console.log(`ok    ${name}: ${detail}`).pipe(Effect.as(true)),
      onFailure: ({ message }) => Console.log(`FAIL  ${name}: ${message}`).pipe(Effect.as(false)),
    }),
  );

const note = (name: string, detail: string) => Console.log(`note  ${name}: ${detail}`).pipe(Effect.as(true));

const localChecks = (url: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const { path } = yield* configFilePath;
    const hasFile = yield* files.exists(path);
    const built = yield* files.exists(`${WEB_ROOT}/index.html`);
    const service = callService(
      url,
      (client) =>
        client
          .serviceStatus({})
          .pipe(
            Effect.map(
              ({ agent, mode, version }) => `version ${version}, ${mode} mode, ${agent.inference} inference`,
            ),
          ),
      "5 seconds",
    );
    return [
      yield* note("Bun", Bun.version),
      yield* note("Config file", hasFile ? path : `none at ${path}, so defaults apply`),
      built
        ? yield* note("Web app", "built")
        : yield* note("Web app", "not built yet; `bun start` builds it"),
      // A service that is not running yet is not a fault, so this only informs.
      yield* service.pipe(
        Effect.catch(({ message }) => Effect.succeed(message)),
        Effect.flatMap((detail) => note("Service", detail)),
      ),
    ];
  });

/** A public release that has been in Discogs since the start. */
const KNOWN_RELEASE = ReleaseId.make(1);

const payer = {
  subscription: "paid by the OpenCode Go subscription",
  balance: "billed to the OpenCode balance",
} as const;

const liveChecks = (catalog: CatalogLocation | undefined) =>
  Effect.gen(function* () {
    const console = yield* OpenCodeConsole;
    const releases = yield* ReleaseCatalog;
    const gateway = yield* ConnectorGateway;
    return [
      yield* check(
        "OpenCode",
        console
          .chatRoute(CONSOLE_MODEL)
          .pipe(Effect.map(({ paidBy }) => `${CONSOLE_MODEL}, ${payer[paidBy]}`)),
      ),
      yield* check(
        "Discogs",
        releases.lookUp(KNOWN_RELEASE).pipe(Effect.map(({ title }) => `found "${title}"`)),
      ),
      catalog === undefined
        ? yield* gateway.baseUrl("Pinecone").pipe(
            Effect.as("the connector is ready, but no catalog index is set. Discogs alone is enough"),
            Effect.orElseSucceed(() => "not set up. Discogs alone is enough"),
            Effect.flatMap((detail) => note("Pinecone", detail)),
          )
        : yield* check(
            "Pinecone",
            // Asked like a dig asks, with facts to hold on to, and past the fallback to Discogs.
            releases
              .find({ text: "Fusion Japan", styles: ["Fusion"], country: "Japan", depth: "deep", limit: 5 })
              .pipe(
                Effect.flatMap(({ releases: found, trouble }) =>
                  trouble === null ? Effect.succeed(found.length) : Effect.fail(trouble),
                ),
                Effect.map((count) =>
                  count === 0
                    ? "it answers, but found nothing. Check the names of the index and its namespace"
                    : `found ${count} records by meaning`,
                ),
              ),
          ),
    ];
  });

const paidCheck = Effect.gen(function* () {
  const console = yield* OpenCodeConsole;
  const send = yield* FetchHttpClient.Fetch;
  const billed: Array<number> = [];
  const route = console.chatRoute(CONSOLE_MODEL);
  const model = makeConsoleModel({
    baseUrl: route.pipe(Effect.map(({ baseUrl }) => baseUrl)),
    fetch: (url, init) => send(url, init),
    onBilledCost: (usd) => void billed.push(usd),
  });
  return yield* check(
    "Paid inference",
    askOnce(model, "Say hi").pipe(
      Effect.map(({ estimatedCostUsd, text }) => {
        const bill = billed.at(-1);
        const cost =
          bill === undefined ? `about $${estimatedCostUsd.toFixed(6)}` : `$${bill.toFixed(6)} billed`;
        return `${CONSOLE_MODEL} answered ${JSON.stringify(text.slice(0, 80))} for ${cost}`;
      }),
    ),
  );
});

export interface DoctorOptions {
  readonly url: string;
  readonly live: boolean;
  readonly paid: boolean;
  readonly catalog: CatalogLocation | undefined;
}

/** Reports on this machine, and only when asked on the connectors behind it. */
export const doctor = Effect.fn("doctor")(function* ({ catalog, live, paid, url }: DoctorOptions) {
  const local = yield* localChecks(url);
  const Connectors = Layer.merge(layerLiveCatalog(catalog), OpenCodeConsole.layer).pipe(
    Layer.provideMerge(ConnectorGateway.layer),
    Layer.provide(FetchHttpClient.layer),
  );
  const remote = live ? yield* liveChecks(catalog).pipe(Effect.provide(Connectors)) : [];
  const spent = paid ? [yield* paidCheck.pipe(Effect.provide(Connectors))] : [];
  const count = [...local, ...remote, ...spent].filter((passed) => !passed).length;
  if (count > 0) return yield* new ChecksFailed({ count });
});

import type { CatalogLocation } from "@picky/connectors";
import type { Mode } from "@picky/contracts";
import { Config, Effect, Option, Schema } from "effect";
import { Flag } from "effect/cli";

// Every setting works the same way: the flag wins, then its PICKY_ variable,
// then the config file (see config-file.ts), then the default. No setting holds
// a credential, because the Sprite gateway has them all.

const Port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 }));

const host = Flag.String("host").pipe(
  Flag.withDescription("Address the service listens on, or PICKY_HOST"),
  Flag.withFallbackConfig(Config.String("PICKY_HOST")),
  Flag.withDefault("127.0.0.1"),
);

const port = Flag.Int("port").pipe(
  Flag.withDescription("Port the service listens on, or PICKY_PORT"),
  Flag.withFallbackConfig(Config.Int("PICKY_PORT")),
  Flag.withDefault(8080),
  Flag.withSchema(Port),
);

/** Where the service is. `serve` listens there and every other command calls it. */
export const addressFlags = { host, port };

export interface Address {
  readonly host: string;
  readonly port: number;
}

/** The URL for a client on this machine. A wildcard address is reached on loopback. */
export const clientUrl = ({ host: listening, port: number }: Address) => {
  const wildcard = listening === "0.0.0.0" || listening === "::";
  const name = wildcard ? "127.0.0.1" : listening.includes(":") ? `[${listening}]` : listening;
  return `http://${name}:${number}`;
};

/**
 * The URL to open in a browser on this machine. It has a name instead of an
 * address, because some labels do not let their videos play on a page without one.
 */
export const pageUrl = (address: Address) => clientUrl(address).replace("//127.0.0.1:", "//localhost:");

const mode = Flag.Literals("mode", ["fixture", "live"]).pipe(
  Flag.withDescription("fixture: invented records, offline. live: real connectors. Or PICKY_MODE"),
  Flag.withFallbackConfig(Config.Literals(["fixture", "live"], "PICKY_MODE")),
  Flag.withDefault("fixture"),
);

const dataDirectory = Flag.String("data-dir").pipe(
  Flag.withDescription("Where to keep the databases, or PICKY_DATA_DIR. The default is ~/.local/share/picky"),
  Flag.withFallbackConfig(Config.String("PICKY_DATA_DIR")),
  Flag.optional,
);

const allowPaidInference = Flag.Boolean("allow-paid-inference").pipe(
  Flag.withDescription("Let the live agent call a paid model, or PICKY_ALLOW_PAID_INFERENCE"),
  Flag.withFallbackConfig(Config.Boolean("PICKY_ALLOW_PAID_INFERENCE")),
  Flag.withDefault(false),
);

const catalogIndex = Flag.String("catalog-index").pipe(
  Flag.withDescription("Pinecone index for search by meaning, or PICKY_CATALOG_INDEX"),
  Flag.withFallbackConfig(Config.String("PICKY_CATALOG_INDEX")),
  Flag.optional,
);

const catalogNamespace = Flag.String("catalog-namespace").pipe(
  Flag.withDescription("Namespace in that index, if not its default one, or PICKY_CATALOG_NAMESPACE"),
  Flag.withFallbackConfig(Config.String("PICKY_CATALOG_NAMESPACE")),
  Flag.optional,
);

export const catalogFlags = { catalogIndex, catalogNamespace };

/** What Pinecone calls the namespace of an index that has only one. */
const DEFAULT_NAMESPACE = "__default__";

/** Where to search by meaning. Without an index there is no such place, and Discogs is enough. */
export const catalogLocation = (flags: {
  readonly catalogIndex: Option.Option<string>;
  readonly catalogNamespace: Option.Option<string>;
}): CatalogLocation | undefined =>
  Option.getOrUndefined(
    Option.map(flags.catalogIndex, (index) => ({
      index,
      namespace: Option.getOrElse(flags.catalogNamespace, () => DEFAULT_NAMESPACE),
    })),
  );

export const dataFlags = { mode, dataDirectory };

export const serviceFlags = { ...addressFlags, ...dataFlags, ...catalogFlags, allowPaidInference };

const defaultDataDirectory = Config.String("XDG_DATA_HOME").pipe(
  Config.orElse(() => Config.String("HOME").pipe(Config.map((home) => `${home}/.local/share`))),
  Config.map((base) => `${base}/picky`),
);

/**
 * The directory for one mode. Fixture and live data never share a database, so
 * invented records cannot end up next to real votes.
 */
export const modeDirectory = (chosen: Option.Option<string>, forMode: Mode) =>
  Option.match(chosen, { onNone: () => defaultDataDirectory, onSome: Effect.succeed }).pipe(
    Effect.map((base) => `${base}/${forMode}`),
  );

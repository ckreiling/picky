import { Config, ConfigProvider, Effect, FileSystem, Option, Record, Runtime, Schema, Struct } from "effect";

// Values that belong to one machine, such as the catalog's index name, live in
// a file outside the checkout. This repository is public: they are never in it.

/** The settings the file may hold, and the variable each one stands in for. */
const variables = {
  host: "PICKY_HOST",
  port: "PICKY_PORT",
  mode: "PICKY_MODE",
  dataDir: "PICKY_DATA_DIR",
  allowPaidInference: "PICKY_ALLOW_PAID_INFERENCE",
  catalogIndex: "PICKY_CATALOG_INDEX",
  catalogNamespace: "PICKY_CATALOG_NAMESPACE",
} as const;

const ConfigFile = Schema.Struct({
  host: Schema.optionalKey(Schema.String),
  port: Schema.optionalKey(Schema.Int),
  mode: Schema.optionalKey(Schema.Literals(["fixture", "live"])),
  dataDir: Schema.optionalKey(Schema.String),
  allowPaidInference: Schema.optionalKey(Schema.Boolean),
  catalogIndex: Schema.optionalKey(Schema.String),
  catalogNamespace: Schema.optionalKey(Schema.String),
});

const decodeConfigFile = Schema.decodeUnknownEffect(Schema.fromJsonString(ConfigFile), {
  // A misspelled setting is an error here. Ignoring it would hide the mistake.
  onExcessProperty: "error",
});

export class ConfigFileInvalid extends Schema.TaggedError<
  ConfigFileInvalid,
  { readonly brand: unique symbol }
>()("ConfigFileInvalid", { path: Schema.String, problem: Schema.String }) {
  /** `main.ts` prints the message, so the runtime must not print it again. */
  override readonly [Runtime.errorReported] = false;

  override get message() {
    return `The config file ${this.path} cannot be used: ${this.problem}`;
  }
}

const defaultPath = Config.String("XDG_CONFIG_HOME").pipe(
  Config.orElse(() => Config.String("HOME").pipe(Config.map((home) => `${home}/.config`))),
  Config.map((base) => `${base}/picky/config.json`),
);

/** Where the file is, and whether someone asked for that path by name. */
export const configFilePath = Effect.gen(function* () {
  const chosen = yield* Config.option(Config.String("PICKY_CONFIG"));
  return Option.isSome(chosen)
    ? { path: chosen.value, required: true }
    : { path: yield* defaultPath, required: false };
});

const readFile = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  const { path, required } = yield* configFilePath;
  if (!required && !(yield* files.exists(path))) return ConfigFile.make({});
  const content = yield* files
    .readFileString(path)
    .pipe(Effect.mapError(() => new ConfigFileInvalid({ path, problem: "it cannot be read" })));
  return yield* decodeConfigFile(content).pipe(
    Effect.mapError(({ message }) => new ConfigFileInvalid({ path, problem: message })),
  );
});

/**
 * Lets the file answer for any variable that is not set. Flags already win over
 * variables, so the order is: flag, variable, file, default.
 */
export const ConfigFileLayer = ConfigProvider.layerAdd(
  readFile.pipe(
    Effect.map((settings) =>
      ConfigProvider.fromEnvRecord(
        Record.fromEntries(
          Struct.keys(variables).map((key) => [variables[key], settings[key]?.toString()] as const),
        ),
      ),
    ),
  ),
);

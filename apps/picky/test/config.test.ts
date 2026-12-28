import { BunServices } from "@effect/platform-bun";
import { assert, describe, it } from "@effect/vitest";
import { ConfigProvider, Effect, FileSystem, Layer, Option } from "effect";
import { Command } from "effect/cli";

import { ConfigFileLayer } from "../src/config-file.ts";
import { type Address, addressFlags, catalogLocation, clientUrl } from "../src/settings.ts";

/** Parses the shared flags as every command does, with this file and environment. */
const resolve = (options: {
  readonly file?: object;
  readonly env?: Record<string, string>;
  readonly args?: ReadonlyArray<string>;
}) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const home = yield* files.makeTempDirectoryScoped({ prefix: "picky-config-" });
    if (options.file !== undefined) {
      yield* files.makeDirectory(`${home}/picky`);
      yield* files.writeFileString(`${home}/picky/config.json`, JSON.stringify(options.file));
    }
    const found: Array<Address> = [];
    const command = Command.make("probe", addressFlags, (address) =>
      Effect.sync(() => void found.push(address)),
    );
    const Environment = ConfigProvider.layer(
      ConfigProvider.fromEnvRecord({ XDG_CONFIG_HOME: home, ...options.env }),
    );
    yield* Command.runWith(command, { version: "test" })(options.args ?? []).pipe(
      Effect.provide(ConfigFileLayer.pipe(Layer.provideMerge(Environment))),
    );
    return found[0];
  }).pipe(Effect.provide(BunServices.layer));

describe("settings", () => {
  it.effect("take the flag, then the variable, then the file, then the default", () =>
    Effect.gen(function* () {
      const file = { port: 9001 };
      const env = { PICKY_PORT: "9002" };
      const args = ["--port", "9003"];
      assert.strictEqual((yield* resolve({ file, env, args }))?.port, 9003);
      assert.strictEqual((yield* resolve({ file, env }))?.port, 9002);
      assert.strictEqual((yield* resolve({ file }))?.port, 9001);
      assert.deepStrictEqual(yield* resolve({}), { host: "127.0.0.1", port: 8080 });
    }),
  );

  it.effect("reject a misspelled setting and a named file that is missing", () =>
    Effect.gen(function* () {
      const misspelled = yield* Effect.flip(resolve({ file: { prot: 9001 } }));
      assert.strictEqual(misspelled._tag, "ConfigFileInvalid");
      const missing = yield* Effect.flip(resolve({ env: { PICKY_CONFIG: "/does/not/exist.json" } }));
      assert.strictEqual(missing._tag, "ConfigFileInvalid");
    }),
  );

  it("take an index alone for its default namespace, and no index for Discogs alone", () => {
    const none = Option.none<string>();
    assert.isUndefined(catalogLocation({ catalogIndex: none, catalogNamespace: Option.some("records") }));
    assert.deepStrictEqual(catalogLocation({ catalogIndex: Option.some("vinyl"), catalogNamespace: none }), {
      index: "vinyl",
      namespace: "__default__",
    });
  });

  it("reach a wildcard address on this machine", () => {
    assert.strictEqual(clientUrl({ host: "0.0.0.0", port: 8080 }), "http://127.0.0.1:8080");
    assert.strictEqual(clientUrl({ host: "::1", port: 8080 }), "http://[::1]:8080");
  });
});

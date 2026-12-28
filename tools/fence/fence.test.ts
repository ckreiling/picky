// @effect-diagnostics nodeBuiltinImport:off -- This test runs the real compiler and linter on planted files.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, assert, beforeAll, describe, it } from "vitest";

import { importProblem } from "./boundaries.ts";

const root = path.resolve(import.meta.dirname, "../..");

// A fence that stopped checking looks exactly like clean code. These tests
// plant mistakes and expect the installed tools to complain.

const plants = {
  "floating-effect.ts": 'import { Effect } from "effect";\nEffect.log("never runs");\n',
  "async-function.ts": "export const load = async () => 1;\n",
  "unchecked-index.ts": "export const first = (list: ReadonlyArray<string>): string => list[0];\n",
  "clean.ts": "export const one = 1;\n",
};

const planted = "packages/core/src";
let directory = "";

const run = (command: string, args: ReadonlyArray<string>) => {
  const { status, stderr, stdout } = spawnSync("bunx", [command, ...args], { cwd: root, encoding: "utf8" });
  return { status, output: `${stdout}${stderr}` };
};

beforeAll(() => {
  mkdirSync(path.join(root, planted), { recursive: true });
  directory = mkdtempSync(path.join(root, planted, "fence-canary-"));
  for (const [name, source] of Object.entries(plants)) writeFileSync(path.join(directory, name), source);
  writeFileSync(
    path.join(directory, "tsconfig.json"),
    JSON.stringify({ extends: "../../../../tsconfig.base.json", include: ["*.ts"] }),
  );
  writeFileSync(
    path.join(directory, "lint-me.ts"),
    'import { Database } from "bun:sqlite";\nexport const open = (): any => new Database(":memory:");\n',
  );
});

afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("the compiler", () => {
  it("rejects each planted mistake and accepts clean code", () => {
    const { output, status } = run("effect-tsgo", [
      "tsc",
      "--pretty",
      "false",
      "-p",
      path.join(directory, "tsconfig.json"),
    ]);
    assert.notStrictEqual(status, 0);
    assert.match(output, /floating-effect\.ts.*floatingEffect/);
    assert.match(output, /async-function\.ts.*asyncFunction/);
    assert.match(output, /unchecked-index\.ts.*TS2322/);
    assert.notInclude(output, "clean.ts");
  });
});

describe("the linter", () => {
  it("rejects an import across a boundary and an explicit any", () => {
    const { output, status } = run("oxlint", ["--type-aware", path.join(directory, "lint-me.ts")]);
    assert.notStrictEqual(status, 0);
    assert.include(output, 'packages/core may not import "bun:sqlite"');
    assert.include(output, "no-explicit-any");
  });
});

describe("importProblem", () => {
  it.each([
    ["apps/web/src/main.ts", "@picky/contracts"],
    ["apps/web/src/views/record.ts", "../services/api.ts"],
    ["apps/picky/src/version.ts", "../package.json"],
    ["packages/agent/src/agent.ts", "@earendil-works/pi-ai/models"],
    ["packages/core/test/core.test.ts", "@effect/vitest"],
  ])("lets %s import %s", (file, specifier) => {
    assert.isUndefined(importProblem(file, specifier));
  });

  it.each([
    ["apps/web/src/main.ts", "@picky/core"],
    ["apps/web/src/main.ts", "../../picky/src/cli.ts"],
    ["packages/contracts/src/records.ts", "@picky/core"],
    ["packages/core/src/ports.ts", "@picky/storage"],
    ["packages/core/src/ports.ts", "@effect/vitest"],
    ["packages/agent/src/agent.ts", "@picky/connectors"],
    ["packages/agent/src/agent.ts", "@earendil-works/pi-ai-other"],
    ["packages/unknown/src/index.ts", "effect"],
  ])("stops %s importing %s", (file, specifier) => {
    assert.isDefined(importProblem(file, specifier));
  });
});

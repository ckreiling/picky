import { definePlugin, defineRule, type ESTree } from "@oxlint/plugins";

// The architecture as data. A package may import what its row lists, and
// itself. docs/architecture.md draws the same picture for people.

interface Layer {
  /** Other workspace packages it may import. */
  readonly workspace: ReadonlyArray<string>;
  /** Third-party packages it may import, with their subpaths. */
  readonly external: ReadonlyArray<string>;
}

const layers: Readonly<Record<string, Layer>> = {
  "packages/contracts": { workspace: [], external: ["effect"] },
  "packages/core": { workspace: ["@picky/contracts"], external: ["effect"] },
  "packages/storage": {
    workspace: ["@picky/contracts", "@picky/core"],
    external: ["effect", "@effect/sql-sqlite-bun", "bun:sqlite"],
  },
  "packages/connectors": { workspace: ["@picky/contracts", "@picky/core"], external: ["effect"] },
  "packages/agent": {
    workspace: ["@picky/contracts", "@picky/core"],
    external: ["effect", "@earendil-works/chord", "@earendil-works/pi-ai", "@earendil-works/pi-durable"],
  },
  "apps/picky": {
    workspace: ["@picky/agent", "@picky/connectors", "@picky/contracts", "@picky/core", "@picky/storage"],
    external: ["effect", "@effect/platform-bun"],
  },
  // The browser gets contracts only, so no server code can reach the bundle.
  "apps/web": { workspace: ["@picky/contracts"], external: ["effect"] },
};

// `node:sqlite` is what the agent library opens its file with. Tests watch it close.
const testPackages = ["vitest", "@effect/vitest", "@effect/platform-bun", "node:sqlite"];

const within = (specifier: string, name: string) => specifier === name || specifier.startsWith(`${name}/`);

const locate = (filename: string) => {
  const match = /(?:^|\/)(?<root>(?:packages|apps)\/[^/]+)\/(?<folder>[^/]+)\/(?<rest>.+)$/u.exec(
    filename.replaceAll("\\", "/"),
  );
  const { folder, rest, root } = match?.groups ?? {};
  return root === undefined || folder === undefined || rest === undefined
    ? undefined
    : { root, folder, depth: rest.split("/").length };
};

/** Why this file may not import this module, or `undefined` when it may. */
export const importProblem = (filename: string, specifier: string): string | undefined => {
  const place = locate(filename);
  if (place === undefined || (place.folder !== "src" && place.folder !== "test")) return undefined;
  const layer = layers[place.root];
  if (layer === undefined) return `${place.root} has no row in tools/fence/boundaries.ts. Add one.`;

  if (specifier.startsWith(".")) {
    const climbs = specifier.split("/").filter((part) => part === "..").length;
    // The package root itself is as far up as a relative import may reach.
    return climbs > place.depth
      ? `A relative import may not leave ${place.root}. Import the package by name.`
      : undefined;
  }
  const allowed = [...layer.workspace, ...layer.external, ...(place.folder === "test" ? testPackages : [])];
  return allowed.some((name) => within(specifier, name))
    ? undefined
    : `${place.root} may not import "${specifier}". See docs/architecture.md.`;
};

const layering = defineRule({
  meta: { type: "problem", docs: { description: "Keep imports pointing at the contracts" } },
  create: (context) => {
    const check = (source: ESTree.Expression | null) => {
      if (source?.type !== "Literal" || typeof source.value !== "string") return;
      const problem = importProblem(context.filename, source.value);
      if (problem !== undefined) context.report({ message: problem, node: source });
    };
    return {
      ImportDeclaration: ({ source }) => check(source),
      ExportAllDeclaration: ({ source }) => check(source),
      ExportNamedDeclaration: ({ source }) => check(source),
      ImportExpression: ({ source }) => check(source),
    };
  },
});

export default definePlugin({ meta: { name: "picky" }, rules: { layering } });

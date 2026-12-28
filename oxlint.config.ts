import { defineConfig } from "oxlint";

export default defineConfig({
  ignorePatterns: ["**/dist/**", "**/node_modules/**"],
  plugins: ["typescript", "unicorn", "oxc", "import", "promise"],
  jsPlugins: ["./tools/fence/boundaries.ts"],
  categories: { correctness: "error", suspicious: "error", perf: "error" },
  rules: {
    "picky/layering": "error",
    "import/no-cycle": "error",
    "typescript/no-explicit-any": "error",
    "typescript/no-floating-promises": "error",
    "typescript/no-misused-promises": "error",
    "typescript/no-non-null-assertion": "error",
    "typescript/consistent-type-imports": "error",
    "typescript/switch-exhaustiveness-check": "off",
    eqeqeq: "error",
    "no-console": "error",
    // Style sheets are imported for their effect.
    "import/no-unassigned-import": ["error", { allow: ["**/*.css"] }],
    // `_tag` is how Effect names variants, and `_id` is Pinecone's field.
    "no-underscore-dangle": ["error", { allow: ["_tag", "_id"] }],
    // A generator that may `return yield*` a failure has nothing else to return.
    "typescript/consistent-return": "off",
    // Effect code nests generators and shadows names such as `crate` on purpose.
    "no-shadow": "off",
    "no-await-in-loop": "error",
  },
});

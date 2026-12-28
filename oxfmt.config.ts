import { defineConfig } from "oxfmt";

export default defineConfig({
  printWidth: 110,
  ignorePatterns: ["**/dist/**", "bun.lock", "mise.lock"],
});

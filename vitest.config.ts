import { defineConfig } from "vitest/config";

export default defineConfig({
  // Tests must not depend on a .env file that one machine happens to have.
  envDir: false,
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts", "tools/**/*.test.ts"],
    testTimeout: 20_000,
  },
});

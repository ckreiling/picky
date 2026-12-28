import { defineConfig } from "vite";

export default defineConfig({
  // Picky never reads .env files, and what Vite read from one could end up in the page.
  envDir: false,
  build: {
    target: "es2023",
    // The page's security policy allows no inline scripts or styles from the build.
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
  },
  server: {
    // `bun run dev:web` serves the page and sends calls to a running service.
    proxy: { "/rpc": "http://127.0.0.1:8080", "/api": "http://127.0.0.1:8080" },
  },
});

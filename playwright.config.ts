import { defineConfig } from "@playwright/test";

/**
 * End-to-end tests: the built app (out/, `pnpm exec electron-vite build`) driven
 * through Electron. They need this machine's rekordbox library; see tests/e2e.
 */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 240_000,
  workers: 1,
  reporter: "list"
});

import { defineConfig } from "@playwright/test";

// the specs launch the app with this process's env: a setup preview in the repo's .env
// (LEDROOM_PREVIEW_SETUP) must not change what the tests see
process.env.LEDROOM_PREVIEW_SETUP = "0";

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

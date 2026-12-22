import { defineConfig } from "vitest/config";
import base from "./vitest.config";

// Checks against the real strips and the saved shows (tests/live, `pnpm test:live`):
// not part of `pnpm test`, they need the strips on and, for the look check, a show playing.
// Spread, not mergeConfig: that would append the include list to the unit tests'.
export default defineConfig({
  ...base,
  test: { ...base.test, include: ["tests/live/**/*.live.ts"], testTimeout: 180_000 }
});

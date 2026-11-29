import react from "@vitejs/plugin-react";
import { join } from "path";
import { defineConfig } from "vitest/config";

// Unit tests (tests/unit, Node) and UI tests (tests/ui, jsdom via a
// `@vitest-environment jsdom` comment per file). Same import aliases as the app.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@renderer": join(__dirname, "src/frontend/"),
      "@render": join(__dirname, "src/frontend/"),
      "@backend": join(__dirname, "src/backend")
    }
  },
  esbuild: {
    // the Nest services use legacy decorators
    tsconfigRaw: { compilerOptions: { experimentalDecorators: true } }
  },
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    environment: "node",
    setupFiles: ["tests/setup.ts"],
    restoreMocks: true
  }
});

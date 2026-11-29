// eslint-disable-next-line @typescript-eslint/ban-ts-comment
/* @ts-ignore */
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, swcPlugin } from "electron-vite";
import { join } from "path";

import react from "@vitejs/plugin-react";
import type { Rollup } from "vite";

type RollupLog = Rollup.RollupLog;

/**
 * zod's own comments mention `@__PURE__` in prose, which Rollup reports as a
 * misplaced annotation and strips (no effect on the output). Hide only those.
 */
function onwarn(warning: RollupLog, warn: (warning: RollupLog) => void): void {
  if (warning.code === "INVALID_ANNOTATION" && warning.id?.includes("node_modules")) return;
  warn(warning);
}

export default defineConfig(() => {
  return {
    main: {
      plugins: [swcPlugin()],
      build: {
        lib: { entry: join(__dirname, "src/backend/index.ts") },
        externalizeDeps: true,
        rollupOptions: { onwarn }
      }
    },
    preload: {
      build: {
        lib: { entry: join(__dirname, "src/backend/preload.ts") },
        externalizeDeps: true
      }
    },
    renderer: {
      root: join(__dirname, "src/frontend"),
      build: {
        rollupOptions: {
          input: join(__dirname, "src/frontend/index.html"),
          onwarn
        }
      },
      resolve: {
        alias: {
          "@renderer": join(__dirname, "src/frontend/"),
          "@render": join(__dirname, "src/frontend/"),
          "@backend": join(__dirname, "src/backend")
        }
      },
      plugins: [react(), tailwindcss()]
    }
  };
});

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
/* @ts-ignore */
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv, swcPlugin } from "electron-vite";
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

export default defineConfig(({ mode }) => {
  // the repo's .env at build time (not shipped); see rekordboxDbKey()
  const env = loadEnv(mode, __dirname, "MAIN_VITE_");
  return {
    main: {
      plugins: [swcPlugin()],
      define: {
        __REKORDBOX_DB_KEY__: JSON.stringify(env.MAIN_VITE_REKORDBOX_DB_DECRYPT_KEY ?? ""),
        __UPDATE_TOKEN__: JSON.stringify(env.MAIN_VITE_UPDATE_TOKEN ?? "")
      },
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

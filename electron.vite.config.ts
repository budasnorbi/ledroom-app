// eslint-disable-next-line @typescript-eslint/ban-ts-comment
/* @ts-ignore */
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, swcPlugin } from "electron-vite";
import { join } from "path";

import react from "@vitejs/plugin-react";

export default defineConfig(({}) => {
  return {
    main: {
      plugins: [swcPlugin()],
      build: {
        lib: { entry: join(__dirname, "src/backend/index.ts") },
        externalizeDeps: true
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
          input: join(__dirname, "src/frontend/index.html")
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

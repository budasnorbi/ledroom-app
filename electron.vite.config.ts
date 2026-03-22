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
      build: { externalizeDeps: true }
    },
    preload: {
      build: {
        lib: { entry: join(__dirname, "src/main/preload.ts") },
        externalizeDeps: true
      }
    },
    renderer: {
      resolve: {
        alias: {
          "@renderer": join(__dirname, "src/renderer/"),
          "@render": join(__dirname, "src/renderer/"),
          "@main": join(__dirname, "src/main")
        }
      },
      plugins: [react(), tailwindcss()]
    }
  };
});

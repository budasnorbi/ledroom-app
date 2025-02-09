// eslint-disable-next-line @typescript-eslint/ban-ts-comment
/* @ts-ignore */
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, externalizeDepsPlugin, swcPlugin } from "electron-vite";
import { join } from "path";

import react from "@vitejs/plugin-react";

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), swcPlugin()]
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      lib: { entry: join(__dirname, "src/main/preload.ts") }
    }
  },
  renderer: {
    resolve: {
      alias: {
        "@renderer": join("src/renderer/"),
        "@main": join(__dirname, "src/main")
      }
    },
    plugins: [react(), tailwindcss()]
  }
});

import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// The guest page (index.html). LEDroom's song request server (song-request/server.js)
// serves the built files from dist/ on the guest port; the DJ side is LEDroom's
// Song Requests tab.
const GUEST_API = "http://localhost:3000"

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    proxy: {
      // Guest API + the QR key link (sets the party cookie, then redirects to /).
      "/api": { target: GUEST_API },
      "^/\\?k=": { target: GUEST_API },
    },
  },
})

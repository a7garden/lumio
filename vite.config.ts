import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

// Lumio dev server deliberately avoids the default 5173 port to prevent
// collisions with other local tools; see docs/16-development.md.
const LUMIO_DEV_PORT = 5180;

// Tauri expects a fixed port and may inject HMR options via env at runtime.
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  // Tauri only supports relative paths for production builds.
  base: "./",
  clearScreen: false,
  server: {
    port: LUMIO_DEV_PORT,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: LUMIO_DEV_PORT + 1,
        }
      : undefined,
    watch: {
      // Ignore the Rust backend to avoid spurious reloads during development.
      ignored: ["**/src-tauri/**"],
    },
  },
});

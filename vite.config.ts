import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The dev server proxies API and WebSocket traffic to the Bun server so the
// browser only ever talks to one origin during development.
const serverPort = Number(process.env.GAT_PORT ?? 4317);
const serverTarget = "http://127.0.0.1:" + serverPort;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // "@/..." resolves to the UI sources (shadcn/ui convention).
  resolve: { alias: { "@": fileURLToPath(new URL("./src/web", import.meta.url)) } },
  // Inline (empty) PostCSS config so Vite never picks up a stray
  // postcss config from a parent directory such as $HOME.
  css: { postcss: {} },
  server: {
    port: Number(process.env.GAT_WEB_PORT ?? 5317),
    strictPort: true,
    proxy: {
      "/api": serverTarget,
      "/ws": { target: serverTarget.replace("http", "ws"), ws: true },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
});

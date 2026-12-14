import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

// The dashboard SPA. Built into app/dist/admin so Workers static assets serve it under /admin;
// the Worker (src/routes/admin.ts) answers /admin/api and falls back to index.html for routes.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "/admin/",
  plugins: [vue()],
  build: { outDir: "dist/admin", emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: { proxy: { "/admin/api": "http://localhost:8787", "/admin/cloudflare": "http://localhost:8787", "/favicon.ico": "http://localhost:8787" } },
});

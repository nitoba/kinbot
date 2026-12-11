// The page of the finish's pieces (`bun run pieces`, docs/design/FINISH.md). Its own config on purpose: no proxy, so it can
// never reach a gateway, and no service worker. Nothing here is part of the app's build.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5181, open: false },
  build: { outDir: "dist-pieces", rollupOptions: { input: "pieces.html" } },
});

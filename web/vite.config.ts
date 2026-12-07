import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { pwaPrecache } from "./plugins/pwaPrecache.ts";
import { forkBrand } from "./plugins/fork-brand.ts"; // fork

const gateway = process.env.BOT_GATEWAY ?? "http://127.0.0.1:3780";
// Optional for local development: a gateway session cookie, so the dev server can talk to it without a browser login.
const devCookie = process.env.BOT_SESSION ? { cookie: `bot_session=${process.env.BOT_SESSION}` } : undefined;

// fork: portless (issue #88) serves the dev server at https://<name>.localhost: it sets PORT and HOST, so the server takes
// that port and only that one, and the browser's HMR socket goes to the proxy's port, not to the app's.
const named = process.env.PORT ? { port: Number(process.env.PORT), host: process.env.HOST ?? "127.0.0.1" } : undefined;
const namedUrl = named && process.env.PORTLESS_URL ? new URL(process.env.PORTLESS_URL) : undefined;
const namedHmr = namedUrl
  ? { protocol: namedUrl.protocol === "https:" ? "wss" : "ws", clientPort: Number(namedUrl.port) || (namedUrl.protocol === "https:" ? 443 : 80) }
  : undefined;

export default defineConfig({
  plugins: [forkBrand(), react(), tailwindcss(), pwaPrecache()], // fork: forkBrand
  server: {
    port: named?.port ?? 5180,
    ...(named ? { host: named.host, strictPort: true, hmr: namedHmr } : {}), // fork
    proxy: {
      "/api": { target: gateway, changeOrigin: true, headers: devCookie },
      "/t3": { target: gateway, changeOrigin: true, ws: true, headers: devCookie },
    },
  },
});

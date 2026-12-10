import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { bothLoopbacks } from "./plugins/bothLoopbacks.ts";
import { pwaPrecache } from "./plugins/pwaPrecache.ts";
import { namedServerOptions, overwriteForwarded } from "./plugins/portless.ts";

const gateway = process.env.BOT_GATEWAY ?? "http://127.0.0.1:3780";
// Optional for local development: a gateway session cookie, so the dev server can talk to it without a browser login.
const devCookie = process.env.BOT_SESSION ? { cookie: `bot_session=${process.env.BOT_SESSION}` } : undefined;

export default defineConfig({
  plugins: [react(), tailwindcss(), pwaPrecache(), bothLoopbacks()],
  server: {
    port: 5180,
    ...namedServerOptions(), // Behind portless (issue #88), PORT, HOST, HMR and CORS come from it
    proxy: {
      "/api": { target: gateway, changeOrigin: true, headers: devCookie, configure: (proxy) => overwriteForwarded(proxy) }, // configure
      "/t3": { target: gateway, changeOrigin: true, ws: true, headers: devCookie, configure: (proxy) => overwriteForwarded(proxy) }, // configure
    },
  },
});

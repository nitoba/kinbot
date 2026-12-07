import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { pwaPrecache } from "./plugins/pwaPrecache.ts";
import { forkBrand } from "./plugins/fork-brand.ts"; // fork
import { namedServerOptions, overwriteForwarded } from "./plugins/fork-portless.ts"; // fork

const gateway = process.env.BOT_GATEWAY ?? "http://127.0.0.1:3780";
// Optional for local development: a gateway session cookie, so the dev server can talk to it without a browser login.
const devCookie = process.env.BOT_SESSION ? { cookie: `bot_session=${process.env.BOT_SESSION}` } : undefined;

export default defineConfig({
  plugins: [forkBrand(), react(), tailwindcss(), pwaPrecache()], // fork: forkBrand
  server: {
    port: 5180,
    ...namedServerOptions(), // fork: behind portless (issue #88), PORT, HOST, HMR and CORS come from it
    proxy: {
      "/api": { target: gateway, changeOrigin: true, headers: devCookie, configure: (proxy) => overwriteForwarded(proxy) }, // fork: configure
      "/t3": { target: gateway, changeOrigin: true, ws: true, headers: devCookie, configure: (proxy) => overwriteForwarded(proxy) }, // fork: configure
    },
  },
});

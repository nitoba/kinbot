// fork: the dev server behind a portless proxy (issue #88). portless sets PORT, HOST and PORTLESS_URL; the server takes that
// port, the HMR socket goes to the proxy's port, and the proxy to the gateway says who asked from what Vite itself saw.
import type { IncomingMessage } from "node:http";
import type { ProxyOptions } from "vite";

type Env = Record<string, string | undefined>;

/** The named URL portless gave this dev server, or undefined when it isn't running behind portless. */
export function namedDevUrl(env: Env = process.env): URL | undefined {
  if (!env.PORT || !env.PORTLESS_URL) return undefined;
  try {
    const url = new URL(env.PORTLESS_URL);
    return ["http:", "https:"].includes(url.protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The `server` options for a named run, or nothing for a plain `vite`. CORS allows the named origin only: Vite's default
 * lets any `*.localhost` page read answers and send preflighted requests, and a browser tab on another local name could use
 * that to reach the gateway through this dev server.
 */
export function namedServerOptions(env: Env = process.env) {
  if (!env.PORT) return {};
  const url = namedDevUrl(env);
  const https = url?.protocol === "https:";
  return {
    port: Number(env.PORT),
    host: env.HOST ?? "127.0.0.1",
    strictPort: true,
    cors: url ? { origin: url.origin } : false,
    hmr: url ? { protocol: https ? "wss" : "ws", clientPort: Number(url.port) || (https ? 443 : 80) } : undefined,
  };
}

/**
 * portless keeps an `X-Forwarded-Host/-Proto/-Port` a client sent, and only appends to `X-Forwarded-For`. The gateway
 * reads the first to know which page asked, so the dev server's proxy writes all three from what this server received
 * (Host is set by the browser and a page can't change it) and from PORTLESS_URL, whatever the client put there.
 */
export function forwardHeaders(req: Pick<IncomingMessage, "headers">, env: Env = process.env): Record<string, string> {
  const url = namedDevUrl(env);
  const host = String(req.headers.host ?? "");
  const out: Record<string, string> = { "x-forwarded-host": host };
  if (url) {
    out["x-forwarded-proto"] = url.protocol.slice(0, -1);
    out["x-forwarded-port"] = url.port || (url.protocol === "https:" ? "443" : "80");
  }
  return out;
}

type Header = { setHeader(name: string, value: string): void };
export type ProxyServer = Parameters<NonNullable<ProxyOptions["configure"]>>[0];

/** For a Vite proxy entry's `configure`: rewrite the forwarding headers on every request and WebSocket upgrade. */
export function overwriteForwarded(proxy: ProxyServer, env: Env = process.env) {
  const write = (proxyReq: Header, req: IncomingMessage) => {
    for (const [name, value] of Object.entries(forwardHeaders(req, env))) proxyReq.setHeader(name, value);
  };
  proxy.on("proxyReq", write);
  proxy.on("proxyReqWs", write);
}

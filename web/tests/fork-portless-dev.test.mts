// fork: the dev server behind a portless proxy (issue #88): the forwarding headers it writes for the gateway, and the one
// origin its CORS answers. portless keeps an X-Forwarded-Host a client sent, so the dev server must overwrite it.
import assert from "node:assert/strict";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { createServer as createVite } from "vite";
import { forwardHeaders, namedDevUrl, namedServerOptions, overwriteForwarded } from "../plugins/fork-portless.ts";

const env = { PORT: "4390", HOST: "127.0.0.1", PORTLESS_URL: "https://feat-x.kinbot.localhost" };

test("a plain `vite` run keeps its own options; a named run takes PORT, HOST, HMR and one CORS origin", () => {
  assert.deepEqual(namedServerOptions({}), {});
  assert.equal(namedDevUrl({ PORTLESS_URL: env.PORTLESS_URL }), undefined, "without PORT it is not a portless run");
  assert.deepEqual(namedServerOptions(env), {
    port: 4390,
    host: "127.0.0.1",
    strictPort: true,
    cors: { origin: "https://feat-x.kinbot.localhost" },
    hmr: { protocol: "wss", clientPort: 443 },
  });
  assert.deepEqual(namedServerOptions({ PORT: "4390", PORTLESS_URL: "http://x.localhost:1355" }).hmr, {
    protocol: "ws",
    clientPort: 1355,
  });
  // PORT without a usable PORTLESS_URL: no cross-origin access at all.
  assert.equal(namedServerOptions({ PORT: "4390" }).cors, false);
  assert.equal(namedServerOptions({ PORT: "4390", PORTLESS_URL: "not a url" }).cors, false);
});

test("the forwarding headers come from the Host Vite received and from PORTLESS_URL, never from the client", () => {
  const forged = {
    headers: {
      host: "feat-x.kinbot.localhost",
      "x-forwarded-host": "evil.localhost",
      "x-forwarded-proto": "http",
      "x-forwarded-port": "80",
    },
  };
  assert.deepEqual(forwardHeaders(forged, env), {
    "x-forwarded-host": "feat-x.kinbot.localhost",
    "x-forwarded-proto": "https",
    "x-forwarded-port": "443",
  });
  assert.deepEqual(
    forwardHeaders({ headers: { host: "x.localhost:1355" } }, { PORT: "1", PORTLESS_URL: "http://x.localhost:1355" }),
    {
      "x-forwarded-host": "x.localhost:1355",
      "x-forwarded-proto": "http",
      "x-forwarded-port": "1355",
    },
  );
});

test("overwriteForwarded writes them on requests and on WebSocket upgrades", () => {
  const seen: Record<string, string>[] = [];
  const listeners: Record<
    string,
    (proxyReq: { setHeader(name: string, value: string): void }, req: { headers: IncomingHttpHeaders }) => void
  > = {};
  overwriteForwarded({ on: (event, listener) => ((listeners[event] = listener as never), undefined) } as never, env);
  assert.deepEqual(Object.keys(listeners).toSorted(), ["proxyReq", "proxyReqWs"]);
  for (const event of ["proxyReq", "proxyReqWs"]) {
    const headers: Record<string, string> = { "x-forwarded-host": "evil.localhost" };
    listeners[event](
      { setHeader: (name, value) => (headers[name] = value) },
      { headers: { host: "feat-x.kinbot.localhost", "x-forwarded-host": "evil.localhost" } },
    );
    seen.push(headers);
  }
  for (const headers of seen) assert.equal(headers["x-forwarded-host"], "feat-x.kinbot.localhost");
});

// The real thing: a Vite dev server with the same proxy and CORS options, in front of a gateway that records what it gets.
const sockets: Server[] = [];
const listen = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );
const send = (port: number, headers: Record<string, string>, method = "GET", path = "/api/ping") =>
  new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });

test("through a real Vite dev server: a forged X-Forwarded-Host is replaced, and another *.localhost origin gets no CORS answer", async () => {
  const got: IncomingHttpHeaders[] = [];
  const gateway = createServer((req, res) => {
    got.push(req.headers);
    res.end("ok");
  });
  sockets.push(gateway);
  const gatewayPort = await listen(gateway);
  const vite = await createVite({
    configFile: false,
    logLevel: "silent",
    root: new URL("../", import.meta.url).pathname,
    server: {
      ...namedServerOptions({ ...env, PORT: "0" }),
      strictPort: false,
      hmr: false,
      proxy: {
        "/api": {
          target: `http://127.0.0.1:${gatewayPort}`,
          changeOrigin: true,
          configure: (proxy) => overwriteForwarded(proxy, env),
        },
      },
    },
  });
  after(() => vite.close());
  await vite.listen();
  const vitePort = (vite.httpServer!.address() as AddressInfo).port;

  // portless -> Vite: Host is the routed name; the client's own X-Forwarded-* are kept by portless, so they arrive here.
  const answer = await send(vitePort, {
    host: "feat-x.kinbot.localhost",
    origin: "https://evil.localhost",
    "x-forwarded-host": "evil.localhost",
    "x-forwarded-proto": "http",
    "x-forwarded-for": "::1",
  });
  assert.equal(answer.status, 200);
  assert.equal(got.at(-1)!["x-forwarded-host"], "feat-x.kinbot.localhost");
  assert.equal(got.at(-1)!["x-forwarded-proto"], "https");
  assert.equal(got.at(-1)!["x-forwarded-port"], "443");

  // CORS: the only origin answered is the named one, for a simple request and for the preflight.
  assert.equal(answer.headers["access-control-allow-origin"], "https://feat-x.kinbot.localhost");
  const preflight = await send(
    vitePort,
    {
      host: "feat-x.kinbot.localhost",
      origin: "https://evil.localhost",
      "access-control-request-method": "POST",
      "access-control-request-headers": "x-forwarded-host,content-type",
    },
    "OPTIONS",
  );
  assert.equal(preflight.headers["access-control-allow-origin"], "https://feat-x.kinbot.localhost");
});

after(() => Promise.all(sockets.map((server) => new Promise((resolve) => server.close(resolve)))));

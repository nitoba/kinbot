import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { connect, createServer as createNetServer, type AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { listenOnHeld } from "./fork-listen.mts";

// The gateway's startup: bind port 0 first, then let the HTTP server (and the WebSocket upgrade it routes) use it.
async function serveOnHeld(versions?: Record<string, string | undefined>) {
  const held = createNetServer();
  await new Promise<void>((resolve) => held.listen(0, "127.0.0.1", resolve));
  const { port } = held.address() as AddressInfo;
  const server: Server = createServer((_req, res) => res.end("served"));
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) =>
    wss.handleUpgrade(req, socket, head, (client) => client.on("message", (data) => client.send(`echo ${data}`))),
  );
  await new Promise<void>((resolve) => listenOnHeld(server, held, resolve, versions));
  return { port, close: () => (held.close(), server.closeAllConnections(), server.close()) };
}

// Forwarding works on both runtimes; Node's takeover is what Bun can't do (its requests would hang), so only Node runs it.
const runtimes: [string, Record<string, string | undefined>][] = [
  ...(process.versions.bun
    ? []
    : ([["Node's takeover", { node: "24.0.0" }]] as [string, Record<string, string | undefined>][])),
  ["Bun's forwarding", { node: "24.0.0", bun: "1.4.5" }],
];
for (const [name, versions] of runtimes) {
  test(`${name}: a request and a WebSocket reach the HTTP server on the held port`, async () => {
    const app = await serveOnHeld(versions);
    try {
      const response = await fetch(`http://127.0.0.1:${app.port}/`, { signal: AbortSignal.timeout(3000) });
      assert.equal(await response.text(), "served");
      const socket = new WebSocket(`ws://127.0.0.1:${app.port}/`);
      const reply = await new Promise<string>((resolve, reject) => {
        socket.once("open", () => socket.send("hi"));
        socket.once("message", (data) => resolve(String(data)));
        socket.once("error", reject);
        setTimeout(() => reject(new Error("no WebSocket reply")), 3000).unref();
      });
      assert.equal(reply, "echo hi");
      socket.close();
    } finally {
      app.close();
    }
  });

  // Same as Node's own HTTP server: a client that ends its side right after the request still gets the reply.
  // (Neither runtime answers one whose reply comes later; Node's http server ends such a socket too.)
  test(`${name}: a client that ends its side after the request gets the reply, as on Node`, async () => {
    const app = await serveOnHeld(versions);
    try {
      const reply = await new Promise<string>((resolve, reject) => {
        const socket = connect(app.port, "127.0.0.1", () =>
          socket.end("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"),
        );
        let text = "";
        socket.on("data", (chunk) => (text += chunk));
        socket.on("close", () => resolve(text));
        socket.on("error", reject);
        setTimeout(() => reject(new Error("no reply to a half-closed request")), 3000).unref();
      });
      assert.match(reply, /^HTTP\/1\.1 200/);
      assert.match(reply, /served$/);
    } finally {
      app.close();
    }
  });
}

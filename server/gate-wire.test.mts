// (#306, stage 2.1) The gate is the one choke point: it is asked before every handler of the gateway's HTTP server and of its
// WebSocket upgrades, no other server answers routes, and a refused request never reaches a handler.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ORG_A, ORG_B, membership, person, world } from "./fake-gate.mts";
import { createGate } from "./gate.mts";
import type { Principal } from "./principal.mts";

const here = path.dirname(fileURLToPath(import.meta.url));
const gateway = readFileSync(path.join(here, "gateway.mts"), "utf8");

test("the gateway asks the gate before the account's routes, the tool servers, T3 and every other handler", () => {
  const handler = gateway.slice(gateway.indexOf("const server = http.createServer("));
  const asked = handler.indexOf("gate.check(req, url)");
  assert.ok(asked > 0, "the HTTP handler asks the gate");
  for (const later of [
    "accountRoutes.handle(req, res, url)",
    "authRoutes.handle(req, res, url)",
    "webhookRoutes().handle(",
    "handleMcpHttp(req, res",
    "t3Tools.handle(req, res, p)",
    "executorProxy.handle(req, res)",
    "proxyT3(req, res",
    "roomRoutes.handle(req, res, url",
    "botRoutes().handle(req, res, url)",
    "serveStatic(req, res, p)",
  ])
    assert.ok(handler.indexOf(later, asked) > asked, `${later} comes after the gate`);
  // Before it only the health check, the closed port's own routes, an access key's and the cluster peers' answer.
  const before = handler.slice(0, asked);
  for (const name of [
    "roomRoutes",
    "botRoutes",
    "accountRoutes",
    "authRoutes",
    "proxyT3",
    "machineRoutes",
    "serveStatic(req, res, p)",
  ])
    assert.ok(!before.includes(name), `${name} answers before the gate`);
});

test("a WebSocket upgrade is asked of the gate before anything else is done with its socket", () => {
  const upgrade = gateway.slice(gateway.indexOf('server.on("upgrade"'));
  const asked = upgrade.indexOf("gate.check(req, url)");
  assert.ok(asked > 0);
  assert.ok(upgrade.indexOf("liveDictationUpgrade(req, socket, head, url)") > asked);
  assert.ok(upgrade.indexOf("upgradeT3(req, socket, head, url") > asked);
  assert.ok(upgrade.indexOf("handleUpgrade(") === -1 || upgrade.indexOf("handleUpgrade(") > asked);
});

test("only the gateway's own servers answer routes, and each hands its requests to the one handler", () => {
  const found: string[] = [];
  for (const file of readdirSync(here).filter((name) => name.endsWith(".mts") && !/(\.test|-testkit)\.mts$/.test(name)))
    for (const line of readFileSync(path.join(here, file), "utf8").split("\n"))
      if (/\b(?:http|https)\.createServer\(|\bnew WebSocketServer\(/.test(line) && !/^\s*\/\//.test(line))
        found.push(`${file}: ${line.trim()}`);
  assert.deepEqual(
    found.filter((line) => !line.startsWith("fake-")).toSorted(),
    [
      "gateway.mts: const closed = http.createServer(answer);", // answers one closed page, nothing else
      "gateway.mts: const liveWss = new WebSocketServer({ noServer: true, maxPayload: MAX_LIVE_FRAME_BYTES, perMessageDeflate: false });",
      'gateway.mts: const listener = http.createServer((req, res) => server.emit("request", req, res));',
      "gateway.mts: const server = http.createServer(async (req, res) => {",
      'loopback-twin.mts: const listener = http.createServer((req, res) => server.emit("request", req, res));',
      "loopback-twin.mts: const probe = http.createServer();",
      // Upgraded only by `upgradeT3`, which the gateway calls after the gate has let the request through.
      "t3-proxy.mts: const chatWss = new WebSocketServer({",
      "t3-proxy.mts: const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD });",
    ].toSorted(),
  );
});

/** A server whose one handler runs only when the gate lets a request through; who asks is the `x-principal` header. */
async function serve() {
  const reached: string[] = [];
  const gate = createGate({
    resolve: async (req) => JSON.parse(String(req.headers["x-principal"] ?? '{"kind":"anonymous"}')) as Principal,
    world,
    log: () => {},
  });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    const verdict = await gate.check(req, url);
    if (!verdict.allow) {
      res.writeHead(verdict.status, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: verdict.status === 401 ? "login required" : "not found" }));
    }
    reached.push(`${req.method} ${url.pathname}`);
    res.end("handled");
  });
  server.on("upgrade", async (req, socket) => {
    const verdict = await gate.check(req, new URL(req.url!, "http://x"));
    if (!verdict.allow) {
      socket.write(`HTTP/1.1 ${verdict.status} Refused\r\nConnection: close\r\n\r\n`);
      return socket.destroy();
    }
    reached.push(`UPGRADE ${req.url}`);
    socket.end("HTTP/1.1 101 Switching Protocols\r\n\r\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return { port, reached, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

const as = (principal: Principal) => ({ "x-principal": JSON.stringify(principal) });
const member = person(membership(ORG_A, "member", ["roomA1"]));

test("on the wire: a refused request is answered 404 or 401 and never reaches the handler", async () => {
  const app = await serve();
  try {
    const ask = (method: string, address: string, headers: Record<string, string>) =>
      fetch(`http://127.0.0.1:${app.port}${address}`, { method, headers });
    assert.equal((await ask("GET", "/api/rooms/roomB1", as(member))).status, 404);
    assert.equal((await ask("GET", "/api/bots/alpha", as(member))).status, 404);
    assert.equal((await ask("POST", "/t3/api/auth/pairing-token", as(member))).status, 404);
    assert.equal((await ask("GET", "/api/rooms/roomA1", {})).status, 401);
    assert.deepEqual(app.reached, []);
    const refused = await ask("GET", "/api/rooms/roomB1", as(member));
    assert.deepEqual(await refused.json(), { error: "not found" }); // nothing says the room is there
    assert.equal((await ask("GET", "/api/rooms/roomA1", as(member))).status, 200);
    assert.equal((await ask("GET", "/api/system", as({ kind: "server-owner", personId: "owner" }))).status, 200);
    assert.deepEqual(app.reached, ["GET /api/rooms/roomA1", "GET /api/system"]);
  } finally {
    await app.close();
  }
});

test("on the wire: a person's WebSocket upgrade to T3 is refused before the socket is taken", async () => {
  const app = await serve();
  try {
    const upgrade = (address: string, principal: Principal) =>
      new Promise<string>((resolve, reject) => {
        const socket = net.connect(app.port, "127.0.0.1", () => {
          socket.write(
            `GET ${address} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\nx-principal: ${JSON.stringify(principal)}\r\n\r\n`,
          );
        });
        let text = "";
        socket.on("data", (chunk) => (text += chunk));
        socket.on("close", () => resolve(text.split("\r\n")[0] ?? ""));
        socket.on("error", reject);
      });
    assert.match(await upgrade("/t3/ws", member), /^HTTP\/1\.1 404/);
    assert.match(await upgrade("/t3/environments/e1/ws", person(membership(ORG_B, "owner"))), /^HTTP\/1\.1 404/);
    assert.match(await upgrade("/api/voice/cloud/live", member), /^HTTP\/1\.1 404/);
    assert.match(await upgrade("/t3/ws", { kind: "anonymous" }), /^HTTP\/1\.1 401/);
    assert.deepEqual(app.reached, []);
    assert.match(await upgrade("/t3/ws", { kind: "server-owner", personId: "owner" }), /^HTTP\/1\.1 101/);
    assert.deepEqual(app.reached, ["UPGRADE /t3/ws"]);
  } finally {
    await app.close();
  }
});

// The fixture's slow door (`--slow`): an /api answer waits, anything else doesn't, and what goes through is untouched.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { startSlowDoor } from "./fixture-slow.mts";

const seen: { method?: string; url?: string; host?: string; body: string }[] = [];
const read = async (incoming: IncomingMessage) => {
  let body = "";
  for await (const piece of incoming) body += piece;
  return body;
};
const gateway = createServer(async (incoming, outgoing) => {
  seen.push({ method: incoming.method, url: incoming.url, host: incoming.headers.host, body: await read(incoming) });
  outgoing.writeHead(201, { "content-type": "application/json", "x-kinbot-key": "k" });
  outgoing.end('{"ok":true}');
});
const upgraded = new Set<import("node:stream").Duplex>();
gateway.on("upgrade", (_incoming, socket) => {
  upgraded.add(socket);
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
  socket.on("data", (data) => socket.write(`echo ${data}`));
  socket.on("error", () => {});
});
let door: Awaited<ReturnType<typeof startSlowDoor>>;
before(async () => {
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  door = await startSlowDoor(`http://127.0.0.1:${(gateway.address() as AddressInfo).port}`, 250);
});
after(async () => {
  await door.close();
  gateway.closeAllConnections();
  // An upgraded socket is no longer the server's to close.
  for (const socket of upgraded) socket.destroy();
  await new Promise((resolve) => gateway.close(resolve));
});
const timed = async (path: string, init?: RequestInit) => {
  const from = performance.now();
  const answer = await fetch(door.url + path, init);
  return { answer, body: await answer.text(), ms: performance.now() - from };
};

test("an /api answer waits, and comes through whole", async () => {
  const { answer, body, ms } = await timed("/api/settings", { method: "PUT", body: "hello" });
  assert.ok(ms >= 240, `it waited (${Math.round(ms)} ms)`);
  assert.equal(answer.status, 201);
  assert.equal(answer.headers.get("x-kinbot-key"), "k");
  assert.equal(body, '{"ok":true}');
  const last = seen.at(-1)!;
  assert.deepEqual([last.method, last.url, last.body], ["PUT", "/api/settings", "hello"]);
  assert.equal(last.host, new URL(door.url).host, "the gateway sees the door's own name");
});

test("a page and an event stream don't wait", async () => {
  assert.ok((await timed("/index.html")).ms < 200);
  assert.ok((await timed("/api/providers/events", { headers: { accept: "text/event-stream" } })).ms < 200);
});

test("a socket goes both ways", async () => {
  const { hostname, port } = new URL(door.url);
  const socket = connect({ host: hostname, port: Number(port) });
  const got = await new Promise<string>((resolve, reject) => {
    let all = "";
    socket.on("error", reject);
    socket.on("data", (data) => {
      all += data;
      if (all.endsWith("\r\n\r\n")) socket.write("hi");
      if (all.endsWith("echo hi")) resolve(all);
    });
    socket.write(`GET /t3/ws HTTP/1.1\r\nHost: ${hostname}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`);
  });
  socket.destroy();
  assert.match(got, /^HTTP\/1\.1 101/);
});

test("a wait that isn't a number of milliseconds is refused", async () => {
  await assert.rejects(startSlowDoor("http://127.0.0.1:1", Number.NaN), /milliseconds/);
});

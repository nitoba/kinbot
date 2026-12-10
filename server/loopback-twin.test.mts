// (#245) The other address `localhost` means: held with the app's own port, said when somebody else has it, taken when freed.
import assert from "node:assert/strict";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { test } from "node:test";
import { holdTwin, localhostTakenMessage, twinOf, viaLocalhost, type TwinState } from "./loopback-twin.mts";

const ipv6 = Object.values(networkInterfaces()).some((list) => list?.some((one) => one.address === "::1"));
const both = { skip: !ipv6 && "this computer has no ::1" };

async function listening(host = "127.0.0.1") {
  const server = http.createServer((req, res) => res.end(`${req.url} ${req.socket.remoteAddress}`));
  server.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 101 Switching Protocols\r\n\r\n"));
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

test("which address is the other one", () => {
  for (const host of ["127.0.0.1", "0.0.0.0", "localhost"]) assert.equal(twinOf(host), "::1");
  assert.equal(twinOf("::1"), "127.0.0.1");
  for (const host of ["::", "192.168.1.20", "127.0.0.2"]) assert.equal(twinOf(host), null);
});

test("who got here by a name the other address answers to", () => {
  for (const host of ["localhost:3780", "LOCALHOST:3780", "work.kinbot.localhost:3780", "localhost.:3780"])
    assert.equal(viaLocalhost(host, 3780), true, host);
  // Another port is a proxy's own (portless, Vite), and an address names only itself.
  for (const host of [
    "localhost",
    "kinbot.localhost",
    "localhost:5180",
    "127.0.0.1:3780",
    "[::1]:3780",
    "a-localhost:3780",
    undefined,
  ])
    assert.equal(viaLocalhost(host, 3780), false, String(host));
});

for (const [host, other] of [
  ["127.0.0.1", "[::1]"],
  ["::1", "127.0.0.1"],
] as [string, string][])
  test(`on ${host}, ${other} serves the same app, WebSockets too, and nobody else can take it`, both, async (t) => {
    const { server, port } = await listening(host);
    const twin = await holdTwin(server, { host, port });
    t.after(() => (twin.close(), server.close()));
    assert.equal(twin.state(), "held");
    const body = await (await fetch(`http://${other}:${port}/x`)).text();
    assert.equal(body, `/x ${other.replace(/[[\]]/g, "")}`, "the app sees the loopback the request came from");
    const socket = net.connect(port, other.replace(/[[\]]/g, ""));
    socket.write(`GET / HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
    assert.match(String(await new Promise((resolve) => socket.once("data", resolve))), / 101 /);
    socket.destroy();
    const squatter = net.createServer();
    const code = await new Promise((resolve) => {
      squatter.once("error", (error: NodeJS.ErrnoException) => resolve(error.code));
      squatter.listen(port, other.replace(/[[\]]/g, ""), () => resolve("bound"));
    });
    assert.notEqual(code, "bound");
  });

test("taken by another program: it says so once, and takes the port when it is free", both, async (t) => {
  const { server, port } = await listening();
  const squatter = net.createServer();
  await new Promise<void>((resolve) => squatter.listen(port, "::1", resolve));
  const seen: TwinState[] = [];
  const twin = await holdTwin(server, { host: "127.0.0.1", port, retryMs: 20, onChange: (state) => seen.push(state) });
  t.after(() => (twin.close(), server.close()));
  assert.equal(twin.state(), "taken");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(seen, ["taken"]);
  await new Promise((resolve) => squatter.close(resolve));
  for (let i = 0; i < 200 && twin.state() !== "held"; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(seen, ["taken", "held"]);
});

test("a computer without the address is as before: nothing held, nothing said", async (t) => {
  const { server, port } = await listening();
  const squatter = net.createServer();
  // The bind fails as it does without IPv6, where Bun gives the same code as for a port in use.
  await new Promise<void>((resolve) => (ipv6 ? squatter.listen(port, "::1", resolve) : resolve()));
  const seen: TwinState[] = [];
  const options = { host: "127.0.0.1", port, present: () => false, onChange: (state: TwinState) => seen.push(state) };
  const twin = await holdTwin(server, options);
  t.after(() => (twin.close(), server.close(), squatter.close()));
  assert.deepEqual([twin.state(), seen], ["absent", []]);
});

test("what it says names the port, the danger and the way out", () => {
  assert.match(
    localhostTakenMessage(3780, "127.0.0.1"),
    /port 3780 of \[::1\].*Until then, open Kinbot at http:\/\/127\.0\.0\.1:3780\./,
  );
  assert.match(localhostTakenMessage(3780, "::1"), /port 3780 of 127\.0\.0\.1.*http:\/\/\[::1\]:3780\./);
  assert.match(localhostTakenMessage(3790, "127.0.0.1", "work"), /the profile work.*don't open that profile/);
});

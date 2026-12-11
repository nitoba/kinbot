// (#173) The sign-in limit while bots are isolated: a bot on the loopback can't use up the count of a browser that comes
// through a tunnel or Tailscale, and the kernel, not the request, says which is which (loopback-peer.mts).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import type { IncomingMessage } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { test } from "node:test";
import { createAttempts } from "./attempts.mts";
import { createPeerCheck, findPeer, keepProxy } from "./loopback-peer.mts";

/** A sign-in request arriving from `peer`, naming `forwarded` as its client. */
const request = (socket: Partial<Socket>, forwarded?: string) =>
  ({
    socket: Object.assign(socket, { remoteAddress: socket.remoteAddress ?? "127.0.0.1" }),
    headers: forwarded ? { "x-forwarded-for": forwarded } : {},
  }) as unknown as IncomingMessage;

/** Five wrong passwords from `req`. */
function fail5(attempts: ReturnType<typeof createAttempts>, req: IncomingMessage) {
  for (let i = 0; i < 5; i++) {
    assert.equal(attempts.waitMs(req, null), 0);
    attempts.begin(req, null);
  }
}

test("isolated: five failures from a bot on the loopback don't block a browser that comes through a proxy", () => {
  const proxy = { remotePort: 40001 } as Socket;
  const attempts = createAttempts({ isolated: () => true, proxyPeer: (socket) => socket === proxy });
  const bot = request({ remotePort: 50000 }, "198.51.100.7");
  fail5(attempts, bot);
  assert.ok(attempts.waitMs(bot, null) > 0, "the bot waits");
  // The bot naming another client changes nothing: on the loopback, not a proxy, it is one count.
  assert.ok(attempts.waitMs(request({ remotePort: 50001 }, "203.0.113.9"), null) > 0);
  // A new browser through the tunnel or Tailscale has a count of its own.
  const browser = request(proxy, "203.0.113.9");
  assert.equal(attempts.clientIp(browser), "203.0.113.9");
  assert.equal(attempts.waitMs(browser, null), 0, "the browser may try");
});

test("isolated: five failures from one client of the proxy don't block another of its clients", () => {
  const proxy = { remotePort: 40001 } as Socket;
  const attempts = createAttempts({ isolated: () => true, proxyPeer: (socket) => socket === proxy });
  fail5(attempts, request(proxy, "198.51.100.7"));
  assert.ok(attempts.waitMs(request(proxy, "198.51.100.7"), null) > 0);
  assert.equal(attempts.waitMs(request(proxy, "203.0.113.9"), null), 0);
});

test("isolated: a proxy that names ::1 or ::ffff:127.x names this computer, one count with 127.0.0.1 (#245)", () => {
  const proxy = { remotePort: 40001 } as Socket;
  const attempts = createAttempts({ isolated: () => true, proxyPeer: (socket) => socket === proxy });
  assert.equal(attempts.clientIp(request(proxy, "::1")), "127.0.0.1");
  assert.equal(attempts.clientIp(request(proxy, "::ffff:127.0.0.1")), "127.0.0.1");
  fail5(attempts, request(proxy, "::1"));
  assert.ok(attempts.waitMs(request(proxy, "127.0.0.1"), null) > 0);
});

const HEADER = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
const at = (address: string, port: number) => ({ peerAddress: address, peerPort: port });
const toServer = { localAddress: "127.0.0.1", localPort: 8787 };

test("the client's side of a connection is found in /proc/net/tcp, with its user", () => {
  const table = [
    HEADER,
    // The server's own end: local 8787, remote 40001. Not the peer.
    "   0: 0100007F:2253 0100007F:9C41 01 00000000:00000000 00:00000000 00000000  1000        0 111 1",
    // The client's end: local 40001, remote 8787, owned by root.
    "   1: 0100007F:9C41 0100007F:2253 01 00000000:00000000 00:00000000 00000000     0        0 222 1",
  ].join("\n");
  assert.deepEqual(findPeer([table], { ...at("127.0.0.1", 40001), ...toServer }, true), { uid: 0, inode: "222" });
  assert.equal(findPeer([table], { ...at("127.0.0.1", 40002), ...toServer }, true), null);
  // The same ports from another loopback address are another connection.
  assert.equal(findPeer([table], { ...at("127.0.0.2", 40001), ...toServer }, true), null);
});

test("a closed connection on the same port (TIME_WAIT, uid 0) never stands for the bot's open one", () => {
  const table = [
    HEADER,
    // The bot's first connection, from 127.0.0.1:40001, closed: TIME_WAIT (06), no owner (uid 0), no inode.
    "   0: 0100007F:9C41 0100007F:2253 06 00000000:00000000 03:00001770 00000000     0        0 0 3",
    // Its next one, from 127.0.0.2:40001, open and the bot's own (uid 1000). Listed after the closed one.
    "   1: 0200007F:9C41 0100007F:2253 01 00000000:00000000 00:00000000 00000000  1000        0 333 1",
  ].join("\n");
  assert.deepEqual(findPeer([table], { ...at("127.0.0.2", 40001), ...toServer }, true), { uid: 1000, inode: "333" });
  // Even on the whole four, a line that isn't open, or has no inode, isn't the client.
  assert.equal(findPeer([table], { ...at("127.0.0.1", 40001), ...toServer }, true), null);
  const noInode = `${HEADER}\n   0: 0100007F:9C41 0100007F:2253 01 00000000:00000000 00:00000000 00000000     0        0 0 1`;
  assert.equal(findPeer([noInode], { ...at("127.0.0.1", 40001), ...toServer }, true), null);
});

test("IPv6 and IPv4-mapped addresses in /proc/net/tcp6 are matched as the socket writes them", () => {
  // ::1 port 40001 -> ::1 port 8787, then ::ffff:127.0.0.2 port 40002 -> ::ffff:127.0.0.1 port 8787 (words little-endian).
  const table = [
    HEADER,
    "   0: 00000000000000000000000001000000:9C41 00000000000000000000000001000000:2253 01 00000000:00000000 00:00000000 00000000     0        0 444 1",
    "   1: 0000000000000000FFFF00000200007F:9C42 0000000000000000FFFF00000100007F:2253 01 00000000:00000000 00:00000000 00000000     0        0 555 1",
  ].join("\n");
  assert.deepEqual(findPeer([table], { ...at("::1", 40001), localAddress: "::1", localPort: 8787 }, true), {
    uid: 0,
    inode: "444",
  });
  for (const [peer, local] of [
    ["::ffff:127.0.0.2", "::ffff:127.0.0.1"],
    ["127.0.0.2", "127.0.0.1"],
  ])
    assert.deepEqual(findPeer([table], { ...at(peer!, 40002), localAddress: local!, localPort: 8787 }, true), {
      uid: 0,
      inode: "555",
    });
  assert.equal(findPeer([table], { ...at("::1", 40002), localAddress: "::1", localPort: 8787 }, true), null);
});

test("on a real loopback, a bot that closes one connection and opens the next from 127.0.0.2 on the same port isn't a proxy", async (t) => {
  if (process.platform !== "linux") return t.skip("reads /proc");
  if (process.getuid?.() === 0) return t.skip("the TIME_WAIT line's uid 0 is this user's own");
  // This process is the bot: its open connection is its own user's; only the closed one (uid 0) could pass for a proxy.
  const check = createPeerCheck();
  const seen: boolean[] = [];
  const server = net.createServer((socket) => {
    seen.push(check(socket));
    socket.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const connect = (localAddress: string, localPort?: number) =>
    new Promise<number>((resolve, reject) => {
      const socket = net.connect({ host: "127.0.0.1", port, localAddress, ...(localPort ? { localPort } : {}) });
      socket.on("error", reject);
      // The client closes first, so its end is the one left in TIME_WAIT.
      socket.on("connect", () => {
        const own = socket.localPort!;
        socket.on("close", () => resolve(own));
        socket.end();
      });
      socket.resume();
    });
  const first = await connect("127.0.0.1");
  await connect("127.0.0.2", first).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EADDRNOTAVAIL") throw error;
    t.skip("127.0.0.2 isn't on this loopback");
  });
  assert.deepEqual(seen, [false, false]);
});

test("a connection from this process (the bots' own user, no proxy of ours) isn't believed", async (t) => {
  if (process.platform !== "linux") return t.skip("reads /proc");
  const check = createPeerCheck();
  const seen: boolean[] = [];
  const server = http.createServer((req, res) => {
    seen.push(check(req.socket));
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  await fetch(`http://127.0.0.1:${port}/`, { headers: { "x-forwarded-for": "203.0.113.9" } });
  assert.deepEqual(seen, [false]);
  // Another user on the other end is believed (here, as if this process ran as someone else).
  const asOther = createPeerCheck({ uid: (process.getuid?.() ?? 0) + 1 });
  const other: boolean[] = [];
  server.removeAllListeners("request");
  server.on("request", (req, res) => {
    other.push(asOther(req.socket));
    res.end();
  });
  await fetch(`http://127.0.0.1:${port}/`, { headers: { connection: "close" } });
  assert.deepEqual(other, [true]);
});

test("the cloudflared this gateway started is believed; the same program not started by it isn't", async (t) => {
  if (process.platform !== "linux") return t.skip("reads /proc");
  const dir = mkdtempSync(path.join(tmpdir(), "peer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // A program named cloudflared that sends one request over the loopback (bash's /dev/tcp).
  const program = path.join(dir, "cloudflared");
  writeFileSync(
    program,
    '#!/bin/bash\nexec 3<>/dev/tcp/127.0.0.1/$1\nprintf "GET / HTTP/1.0\\r\\n\\r\\n" >&3\ncat <&3 >/dev/null\n',
    { mode: 0o755 },
  );
  const seen: boolean[] = [];
  const ours = createPeerCheck();
  const someoneElses = createPeerCheck({ self: 1 }); // as if the gateway were another process
  const server = http.createServer((req, res) => {
    seen.push(ours(req.socket), someoneElses(req.socket));
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const run = (keep: boolean) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(program, [String(port)], { stdio: "ignore" });
      const forget = keep && child.pid ? keepProxy(child.pid) : () => {};
      child.on("exit", (code) => {
        forget();
        if (code === 0) resolve();
        else reject(new Error(`exit ${code}`));
      });
    });
  await run(true);
  // A process of this user that the gateway didn't note as its proxy, even named cloudflared, is one count with the bots.
  await run(false);
  assert.deepEqual(seen, [true, false, false, false]);
});

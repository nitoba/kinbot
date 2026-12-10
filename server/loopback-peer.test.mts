// (#173) The sign-in limit while bots are isolated: a bot on the loopback can't use up the count of a browser that comes
// through a tunnel or Tailscale, and the kernel, not the request, says which is which (loopback-peer.mts).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import type { IncomingMessage } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { test } from "node:test";
import { createAttempts } from "./attempts.mts";
import { createPeerCheck, findPeer } from "./loopback-peer.mts";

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

test("the client's side of a connection is found in /proc/net/tcp, with its user", () => {
  const table = [
    "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
    // The server's own end: local 8787, remote 40001. Not the peer.
    "   0: 0100007F:2253 0100007F:9C41 01 00000000:00000000 00:00000000 00000000  1000        0 111 1",
    // The client's end: local 40001, remote 8787, owned by root.
    "   1: 0100007F:9C41 0100007F:2253 01 00000000:00000000 00:00000000 00000000     0        0 222 1",
  ].join("\n");
  assert.deepEqual(findPeer([table], 40001, 8787), { uid: 0, inode: "222" });
  assert.equal(findPeer([table], 40002, 8787), null);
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

test("the cloudflared this gateway started is believed; the same program started by anyone else isn't", async (t) => {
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
  await new Promise<void>((resolve, reject) =>
    spawn(program, [String(port)], { stdio: "ignore" }).on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`exit ${code}`)),
    ),
  );
  assert.deepEqual(seen, [true, false]);
});

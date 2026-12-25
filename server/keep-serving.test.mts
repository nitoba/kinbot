import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import net from "node:net";
import { test } from "node:test";
import { closeOnError, keepServing } from "./keep-serving.mts";
import { listenRefusing } from "./port-hold.mts";

const broken = (code: string) => Object.assign(new Error(code), { code });

test("a server that listens goes on after an error, logged once for its kind", async () => {
  const lines: string[] = [];
  const server = http.createServer((_req, res) => res.end("here"));
  server.once("error", () => assert.fail("the one of its start"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    keepServing(server, (line) => lines.push(line));
    for (const code of ["EMFILE", "EMFILE", "ENFILE"]) server.emit("error", broken(code));
    assert.equal(lines.length, 2);
    const { port } = server.address() as net.AddressInfo;
    assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), "here");
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("a port that is only held goes on after an error too", async () => {
  const held = await listenRefusing(0, "127.0.0.1");
  held!.emit("error", broken("EMFILE"));
  held!.emit("error", broken("EMFILE"));
  assert.ok(held!.listening);
  held!.close();
});

test("a connection cut while it waits is closed, and nothing else", () => {
  let destroyed = 0;
  const socket = Object.assign(new EventEmitter(), { destroy: () => void destroyed++ });
  closeOnError(socket as never);
  socket.emit("error", broken("ECONNRESET"));
  assert.equal(destroyed, 1);
});

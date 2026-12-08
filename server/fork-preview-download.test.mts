// fork: a stream download through the gateway's HTTP proxy (#119) is read as fast as the page takes it, never faster, and stops at
// a cap: a page that stalls does not make the gateway hold what T3 sends, and a download can't run on without end.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { proxyT3 } from "./t3-proxy.mts";

const MB = 1024 * 1024;
const listen = (server: http.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );

/** A T3 that sends `total` bytes as fast as the socket takes them, and says how many it managed. */
function fakeT3(total: number) {
  const state = { written: 0, stopped: false };
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    const chunk = Buffer.alloc(64 * 1024, 1);
    const push = () => {
      while (state.written < total) {
        state.written += chunk.length;
        if (!res.write(chunk)) return void res.once("drain", push);
      }
      res.end();
    };
    res.on("close", () => {
      state.stopped = true;
    });
    push();
  });
  return { server, state };
}

test("the cap ends a download that runs past it", async () => {
  const t3 = fakeT3(40 * MB);
  const t3Port = await listen(t3.server);
  const gateway = http.createServer(
    (req, res) =>
      void proxyT3(req, res, "/download", { baseUrl: `http://127.0.0.1:${t3Port}`, token: "t" }, { maxBytes: 2 * MB }),
  );
  const port = await listen(gateway);
  try {
    let received = 0;
    const outcome = await new Promise<string>((resolve) => {
      http
        .get(`http://127.0.0.1:${port}/x`, (res) => {
          res.on("data", (chunk: Buffer) => {
            received += chunk.length;
          });
          res.on("end", () => resolve("ended"));
          res.on("aborted", () => resolve("aborted"));
          res.on("error", () => resolve("aborted"));
          res.on("close", () => resolve("aborted"));
        })
        .on("error", () => resolve("aborted"));
    });
    assert.equal(outcome, "aborted", "the response is cut, not finished");
    assert.ok(received < 4 * MB, `received ${received}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(t3.state.stopped, true, "T3's side is let go too");
    assert.ok(t3.state.written < 20 * MB, `T3 was left to write ${t3.state.written}`);
  } finally {
    gateway.close();
    gateway.closeAllConnections();
    t3.server.close();
    t3.server.closeAllConnections();
  }
});

test("a page that does not read makes T3 wait: the gateway does not buffer the whole download", async () => {
  const t3 = fakeT3(400 * MB);
  const t3Port = await listen(t3.server);
  const gateway = http.createServer(
    (req, res) => void proxyT3(req, res, "/download", { baseUrl: `http://127.0.0.1:${t3Port}`, token: "t" }),
  );
  const port = await listen(gateway);
  try {
    const request = http.get(`http://127.0.0.1:${port}/x`, (res) => {
      res.pause();
    });
    request.on("error", () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.ok(t3.state.written < 64 * MB, `T3 wrote ${t3.state.written} bytes to a page that read none`);
    request.destroy();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(t3.state.stopped, true, "a page that left stops the read from T3");
  } finally {
    gateway.close();
    gateway.closeAllConnections();
    t3.server.close();
    t3.server.closeAllConnections();
  }
});

// The real gateway goes on when a folder in a bot's can't be read, and when connections are cut as they open.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

const until = async (check: () => boolean, ms: number, what: string) => {
  for (let waited = 0; waited < ms; waited += 100) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`never: ${what}`);
};

test(
  "a folder that can't be read stops neither the gateway nor what it does when a bot's memory changes",
  { timeout: 60_000, skip: process.platform !== "linux" || process.getuid?.() === 0 },
  async () => {
    const fixture = await createFixture();
    const folders = ["alpha/closed", "alpha/library/closed"].map((rel) => path.join(fixture.root, "bots", rel));
    try {
      for (const dir of folders) {
        mkdirSync(dir, { recursive: true });
        chmodSync(dir, 0);
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      assert.equal((await fixture.request("/api/bots")).status, 200);
      // A line the person saved is put back when it is taken out of the file: the gateway does it as soon as it sees the change.
      const memory = path.join(fixture.root, "bots", "alpha", "memory", "MEMORY.md");
      const { revision } = (await fixture.request("/api/memory?slug=alpha")).body.bot;
      const text = "# Alpha memory\n\n- Friday is the delivery day.\n";
      const save = { slug: "alpha", scope: "bot", text, expectedRevision: revision };
      assert.equal((await fixture.request("/api/memory", "PUT", save)).status, 200);
      await new Promise((resolve) => setTimeout(resolve, 2_000)); // the look that the save itself asks for
      writeFileSync(memory, "# Alpha memory\n");
      const back = () => readFileSync(memory, "utf8").includes("Friday is the delivery day");
      await until(back, 15_000, "the line put back, well before the regular look of each minute");
      assert.equal(fixture.logs.match(/couldn't watch /g)?.length, 1, fixture.logs);
    } finally {
      for (const dir of folders) chmodSync(dir, 0o700);
      await fixture.close();
    }
  },
);

test("connections cut as they ask for a WebSocket don't stop the gateway", { timeout: 60_000 }, async () => {
  const fixture = await createFixture();
  try {
    const { port } = new URL(fixture.url);
    const ask = `GET /t3/environments/not-here/ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`;
    for (let n = 0; n < 200; n++)
      await new Promise<void>((resolve) => {
        const socket = net.connect(Number(port), "127.0.0.1", () => {
          socket.write(ask, () => setTimeout(() => socket.resetAndDestroy(), n % 3));
        });
        socket.on("error", () => {});
        socket.on("close", () => resolve());
      });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await fixture.request("/api/bots")).status, 200);
  } finally {
    await fixture.close();
  }
});

test(
  "a request for something that isn't an address is refused, with or without a WebSocket, and the gateway goes on",
  { timeout: 60_000 },
  async () => {
    const fixture = await createFixture();
    try {
      const { port } = new URL(fixture.url);
      const upgrade =
        "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n";
      for (const asked of ["//", "http://[", "//[", "http://a b"])
        for (const more of ["Connection: close\r\n", upgrade]) {
          const answer = await new Promise<string>((resolve) => {
            let said = "";
            const socket = net.connect(Number(port), "127.0.0.1", () =>
              socket.write(`GET ${asked} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${more}\r\n`),
            );
            socket.on("data", (part) => (said += part));
            socket.on("error", () => {});
            socket.on("close", () => resolve(said));
          });
          assert.match(
            answer,
            /^HTTP\/1\.1 400 /,
            `${asked} ${more === upgrade ? "as a WebSocket" : ""}: ${answer.slice(0, 80)}`,
          );
        }
      assert.equal((await fixture.request("/api/bots")).status, 200);
      assert.doesNotMatch(fixture.logs, /Invalid URL/);
    } finally {
      await fixture.close();
    }
  },
);

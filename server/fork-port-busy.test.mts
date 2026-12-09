// Port 3780 held by another program (a Threebot, say): Kinbot says so plainly, with the way out, and ends so a service restarts it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { isPortBusy, portBusyMessage } from "./fork-port-busy.mts";
import { testDir } from "./fork-testdirs.mts";

test("the message names the port, the way out, and what to do about the name", () => {
  const text = portBusyMessage(3780, "/h/.kinbot");
  assert.match(text, /can't listen on port 3780: another program is using it/);
  assert.match(text, /kinbot up --port 3790/);
  assert.match(text, /PORT=3790 in \/h\/\.kinbot\/\.env/);
  assert.match(text, /kinbot address setup/);
  assert.equal(isPortBusy(Object.assign(new Error("x"), { code: "EADDRINUSE" })), true);
  assert.equal(isPortBusy(new Error("x")), false);
});

test("the gateway on a port that something else holds says so and exits, with no stack trace", async () => {
  const holder = http.createServer((_req, res) => res.end(JSON.stringify({ ok: true, version: "0.1.36" })));
  await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
  try {
    const port = (holder.address() as AddressInfo).port;
    const root = testDir("kb-busy-");
    mkdirSync(path.join(root, "home"), { recursive: true });
    const result = spawnSync(process.execPath, [path.join(import.meta.dirname, "cli.mts"), "serve"], {
      env: {
        PATH: process.env.PATH,
        HOME: path.join(root, "home"),
        KINBOT_HOME: path.join(root, "home", ".kinbot"),
        PORT: String(port),
        HOST: "127.0.0.1",
        T3_TOKEN: "x",
        TMPDIR: process.env.TMPDIR,
      },
      encoding: "utf8",
      timeout: 40_000,
    });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, new RegExp(`can't listen on port ${port}: another program is using it`));
    assert.match(result.stderr, /PORT=/);
    assert.doesNotMatch(result.stderr, /EADDRINUSE|\bat .*\.mts:\d+/);
  } finally {
    await new Promise<void>((resolve) => holder.close(() => resolve()));
  }
});

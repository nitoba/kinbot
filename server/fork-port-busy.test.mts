// Port 3780 held by another program (a Threebot, say): Kinbot says so plainly, with the way out, and ends so a service restarts it.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

test("`kinbot up` with a stranger on the port installs and enables nothing", { timeout: 90_000 }, async () => {
  const holder = http.createServer((_req, res) => res.end(JSON.stringify({ ok: true, version: "0.1.36" })));
  await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
  try {
    const port = (holder.address() as AddressInfo).port;
    const root = testDir("kb-busy-up-");
    const home = path.join(root, "home");
    const bin = path.join(root, "bin");
    mkdirSync(path.join(home, ".kinbot"), { recursive: true });
    mkdirSync(bin, { recursive: true });
    const calls = path.join(root, "systemctl.log");
    writeFileSync(path.join(bin, "systemctl"), `#!/bin/sh\necho "$@" >> "${calls}"\nexit 0\n`, { mode: 0o755 });
    // Async: this process answers the CLI's look at the port, so it can't be blocked while the CLI runs.
    const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      execFile(
        process.execPath,
        [path.join(import.meta.dirname, "cli.mts"), "up"],
        {
          env: {
            PATH: `${bin}:${process.env.PATH}`,
            HOME: home,
            KINBOT_HOME: path.join(home, ".kinbot"),
            PORT: String(port),
            T3_TOKEN: "x",
            TMPDIR: process.env.TMPDIR,
          },
          encoding: "utf8",
          timeout: 60_000,
        },
        (error, stdout, stderr) =>
          resolve({ status: error ? ((error as { code?: number }).code ?? 1) : 0, stdout, stderr }),
      );
    });
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stderr, new RegExp(`can't listen on port ${port}: another program is using it`));
    assert.equal(
      existsSync(path.join(home, ".config", "systemd", "user", "kinbot.service")),
      false,
      "no unit was written",
    );
    assert.equal(existsSync(calls), false, "systemctl was never called: nothing enabled to restart-loop");
    assert.doesNotMatch(result.stdout, /is running/);
  } finally {
    await new Promise<void>((resolve) => holder.close(() => resolve()));
  }
});

test(
  "`kinbot up` over a Kinbot that already runs (an older gateway, with no product) goes on: the service is its own",
  { timeout: 90_000 },
  async () => {
    const holder = http.createServer((_req, res) =>
      res.end(JSON.stringify({ ok: true, version: "0.2.0", runtime: "bun" })),
    );
    await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
    try {
      const port = (holder.address() as AddressInfo).port;
      const root = testDir("kb-busy-upgrade-");
      const home = path.join(root, "home");
      const bin = path.join(root, "bin");
      const units = path.join(home, ".config", "systemd", "user");
      mkdirSync(path.join(home, ".kinbot"), { recursive: true });
      mkdirSync(units, { recursive: true });
      mkdirSync(bin, { recursive: true });
      // The service is installed (and running: it is what answers), and `enable --now` won't restart it.
      writeFileSync(
        path.join(units, "kinbot.service"),
        "[Unit]\nDescription=Kinbot\n[Service]\nExecStart=/usr/bin/true\n",
      );
      const calls = path.join(root, "systemctl.log");
      writeFileSync(path.join(bin, "systemctl"), `#!/bin/sh\necho "$@" >> "${calls}"\nexit 0\n`, { mode: 0o755 });
      const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
        execFile(
          process.execPath,
          [path.join(import.meta.dirname, "cli.mts"), "up"],
          {
            env: {
              PATH: `${bin}:${process.env.PATH}`,
              HOME: home,
              KINBOT_HOME: path.join(home, ".kinbot"),
              PORT: String(port),
              T3_TOKEN: "x",
              TMPDIR: process.env.TMPDIR,
            },
            encoding: "utf8",
            timeout: 60_000,
          },
          (error, stdout, stderr) =>
            resolve({ status: error ? ((error as { code?: number }).code ?? 1) : 0, stdout, stderr }),
        );
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.doesNotMatch(result.stderr, /another program is using it/);
      assert.match(result.stdout, /Kinbot 0\.2\.0 is running/);
      assert.match(
        readFileSync(calls, "utf8"),
        /enable --now kinbot\.service/,
        "the unit was written again and enabled",
      );
    } finally {
      await new Promise<void>((resolve) => holder.close(() => resolve()));
    }
  },
);

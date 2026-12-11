// Port 3780 held by another program (a Threebot, say): Kinbot says so plainly, with the way out, and ends so a service restarts it.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { isPortBusy, portBusyMessage, strangerOnPort } from "./port-busy.mts";
import { testDir } from "./testdirs.mts";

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

const ask = (health: { product?: string } | null, listening: boolean, running: boolean) =>
  strangerOnPort({ health: async () => health, listening: async () => listening, serviceRunning: async () => running });

test("only a Kinbot, or anything while our service runs, is ours: every other listener is a stranger", async () => {
  assert.equal(await ask(null, false, false), false, "a free port");
  assert.equal(await ask({ product: "kinbot" }, true, false), false, "a Kinbot says so");
  assert.equal(await ask({}, true, true), false, "an earlier Kinbot, with no product, while our service runs");
  assert.equal(await ask({}, true, false), true, "no product and our service isn't running");
  assert.equal(await ask(null, true, false), true, "a listener with no JSON health: a 404, a page, a raw socket");
  assert.equal(await ask(null, true, true), false, "our own gateway, still starting");
});

/** Something on a free port (never 3780, where the owner's Kinbot runs): `respond` answers HTTP, or nothing at all for a raw TCP listener. */
async function holdPort(respond?: http.RequestListener): Promise<{ port: number; close: () => Promise<void> }> {
  const sockets = new Set<net.Socket>();
  const server: net.Server = respond ? http.createServer(respond) : net.createServer(); // a raw one accepts and never answers
  server.on("connection", (socket: net.Socket) => void sockets.add(socket));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * `kinbot up` with a fake systemctl that logs its calls. `installed` writes our unit first; `running` is what `is-active` says.
 * Async: this process answers the CLI's look at the port, so it can't be blocked while the CLI runs.
 */
async function up(port: number, { installed = false, running = false } = {}) {
  const root = testDir("kb-busy-up-");
  const home = path.join(root, "home");
  const bin = path.join(root, "bin");
  const units = path.join(home, ".config", "systemd", "user");
  mkdirSync(path.join(home, ".kinbot"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  if (installed) {
    mkdirSync(units, { recursive: true });
    writeFileSync(
      path.join(units, "kinbot.service"),
      "[Unit]\nDescription=Kinbot\n[Service]\nExecStart=/usr/bin/true\n",
    );
  }
  const calls = path.join(root, "systemctl.log");
  const active = running ? "echo active; exit 0" : "echo inactive; exit 3";
  writeFileSync(
    path.join(bin, "systemctl"),
    `#!/bin/sh\necho "$@" >> "${calls}"\nif [ "$2" = is-active ]; then ${active}; fi\nexit 0\n`,
    { mode: 0o755 },
  );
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
  const systemctl = existsSync(calls) ? readFileSync(calls, "utf8") : "";
  return { ...result, systemctl, unit: path.join(units, "kinbot.service") };
}

/** Refused with the port-busy message, and nothing written, reloaded or enabled to restart-loop: at most `is-active` was asked. */
function assertRefused(result: Awaited<ReturnType<typeof up>>, port: number, { installed = false } = {}) {
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, new RegExp(`can't listen on port ${port}: another program is using it`));
  assert.doesNotMatch(result.stdout, /is running/);
  assert.equal(existsSync(result.unit), installed, installed ? "our unit stays as it was" : "no unit was written");
  assert.doesNotMatch(result.systemctl, /enable|start|restart|daemon-reload/, "nothing was enabled or started");
}

const strangers: [string, http.RequestListener | undefined][] = [
  [
    "a Kinbot-looking JSON health with no product",
    (_req, res) => res.end(JSON.stringify({ ok: true, version: "0.1.36" })),
  ],
  ["a raw TCP listener", undefined],
  [
    "an HTTP server that 404s",
    (_req, res) => {
      res.statusCode = 404;
      res.end("not found");
    },
  ],
  ["an HTTP server that answers a page, not JSON", (_req, res) => res.end("<html>hello</html>")],
];
for (const [name, respond] of strangers) {
  test(
    `\`kinbot up\` with a stranger on the port installs and enables nothing: ${name}`,
    { timeout: 90_000 },
    async () => {
      const holder = await holdPort(respond);
      try {
        assertRefused(await up(holder.port), holder.port);
      } finally {
        await holder.close();
      }
    },
  );
}

test(
  "`kinbot up` with our service installed but stopped, and a stranger on the port, enables nothing",
  { timeout: 90_000, skip: process.platform !== "linux" && "its fake service is systemd's" },
  async () => {
    for (const respond of [
      undefined,
      (_req: http.IncomingMessage, res: http.ServerResponse) =>
        res.end(JSON.stringify({ ok: true, version: "0.1.36" })),
    ]) {
      const holder = await holdPort(respond);
      try {
        const result = await up(holder.port, { installed: true, running: false });
        assertRefused(result, holder.port, { installed: true });
        assert.match(result.systemctl, /is-active kinbot\.service/);
      } finally {
        await holder.close();
      }
    }
  },
);

test(
  "`kinbot up` over a Kinbot that already runs (an older gateway, with no product) goes on: the service is its own",
  { timeout: 90_000, skip: process.platform !== "linux" && "its fake service is systemd's" },
  async () => {
    const holder = await holdPort((_req, res) =>
      res.end(JSON.stringify({ ok: true, version: "0.2.0", runtime: "bun" })),
    );
    try {
      // The service is installed and running (it is what answers), and `enable --now` won't restart it.
      const result = await up(holder.port, { installed: true, running: true });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.doesNotMatch(result.stderr, /another program is using it/);
      assert.match(result.stdout, /Kinbot 0\.2\.0 is running/);
      assert.match(result.systemctl, /enable --now kinbot\.service/, "the unit was written again and enabled");
    } finally {
      await holder.close();
    }
  },
);

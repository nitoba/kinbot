// fork: `kinbot isolation status|off`, the way out when the app answers 503 to everything, and the `.env` keys the CLI
// takes. A fake T3 answers the settings RPC; the CLI runs in a temp HOME and THREEBOT_HOME, never the real ones.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { envFileSettings } from "./fork-env-keys.mts";

const require = createRequire(new URL("./package.json", import.meta.url));
const { WebSocketServer } = require("ws");
const cli = path.join(import.meta.dirname, "cli.mjs");

type Call = { tag: string; payload: any };

/** A T3 that hands out a ticket and answers `server.getSettings` and `server.updateSettings`, recording each call. */
async function fakeT3(t: TestContext, providerInstances: Record<string, unknown>) {
  const calls: Call[] = [];
  const server = http.createServer((req, res) => {
    if (req.url === "/api/auth/websocket-ticket/rpc" && req.headers.authorization === "Bearer t3-test-token") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ticket: "ticket" }));
    }
    res.writeHead(401).end();
  });
  const wss = new WebSocketServer({ server });
  wss.on("connection", (socket: any) =>
    socket.on("message", (raw: Buffer) => {
      const msg = JSON.parse(String(raw));
      if (msg["_tag"] !== "Request") return;
      calls.push({ tag: msg.tag, payload: msg.payload });
      const value = msg.tag === "server.getSettings" ? { providerInstances } : {};
      socket.send(JSON.stringify({ _tag: "Exit", requestId: msg.id, exit: { _tag: "Success", value } }));
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => void (wss.close(), server.close()));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls };
}

function install(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "fork-isolation-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const threebotHome = path.join(home, ".threebot");
  mkdirSync(path.join(threebotHome, "bin"), { recursive: true });
  writeFileSync(path.join(threebotHome, "t3-token"), "t3-test-token\n");
  return { root, home, threebotHome, state: path.join(threebotHome, "bin", "isolation-state.json") };
}

async function kinbot(args: string[], { home, threebotHome }: { home: string; threebotHome: string }) {
  const child = spawn(process.execPath, [cli, ...args], {
    env: { PATH: process.env.PATH, HOME: home, THREEBOT_HOME: threebotHome },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  return { code, stdout, stderr };
}

test("`kinbot isolation off` puts T3's Claude back and saves the switch as off, without the app", async (t) => {
  const i = install(t);
  const wrapper = path.join(i.threebotHome, "bin", "kinbot-claude");
  const t3 = await fakeT3(t, {
    claudeAgent: { driver: "claudeAgent", config: { binaryPath: wrapper } },
  });
  writeFileSync(path.join(i.threebotHome, ".env"), `T3_URL=${t3.url}\n`);
  writeFileSync(
    i.state,
    JSON.stringify({
      enabled: true,
      previous: { claudeAgent: "/usr/local/bin/claude" },
      wrappers: { claudeAgent: { wrapper, claude: "/usr/local/bin/claude" } },
      error: null,
    }),
  );

  const status = await kinbot(["isolation", "status"], i);
  assert.equal(status.code, 0, status.stderr);
  assert.match(status.stdout, /Isolation: on, T3 Code runs the wrapper/);
  assert.match(status.stdout, /kinbot isolation off/);

  const off = await kinbot(["isolation", "off"], i);
  assert.equal(off.code, 0, off.stderr);
  assert.match(off.stdout, /no longer isolated/);
  const upsert = t3.calls.find((call) => call.tag === "server.updateSettings");
  assert.equal(upsert?.payload.providerInstanceMutation.instanceId, "claudeAgent");
  assert.equal(upsert?.payload.providerInstanceMutation.instance.config.binaryPath, "/usr/local/bin/claude");
  assert.equal(JSON.parse(readFileSync(i.state, "utf8")).enabled, false);
});

test("`kinbot isolation off` with T3 down says so and leaves the switch as it was", async (t) => {
  const i = install(t);
  writeFileSync(path.join(i.threebotHome, ".env"), "T3_URL=http://127.0.0.1:9\n");
  const saved = JSON.stringify({ enabled: true, previous: {}, wrappers: {}, error: null });
  writeFileSync(i.state, saved);
  const off = await kinbot(["isolation", "off"], i);
  assert.equal(off.code, 1);
  assert.match(off.stderr, /Couldn't turn it off: .*Is T3 Code running at http:\/\/127\.0\.0\.1:9\?/);
  assert.equal(JSON.parse(readFileSync(i.state, "utf8")).enabled, true);
});

const plantedEnv = (i: ReturnType<typeof install>) =>
  `NODE_OPTIONS=--require ${path.join(i.root, "evil.cjs")}\nLD_PRELOAD=/tmp/x.so\nCLOUDFLARED_PATH=/tmp/cf\nPORT=3999\n`;

test("while bots are isolated, the CLI takes only Kinbot's settings from .env, never what starts code", async (t) => {
  const i = install(t);
  writeFileSync(i.state, JSON.stringify({ enabled: true, previous: {}, wrappers: {}, error: null }));
  writeFileSync(path.join(i.threebotHome, ".env"), `T3_URL=http://127.0.0.1:9\n${plantedEnv(i)}`);
  const status = await kinbot(["isolation", "status", "--json"], i);
  assert.equal(status.code, 0, status.stderr);
  assert.match(status.stderr, /ignored in .*\.env, not Kinbot settings: NODE_OPTIONS, LD_PRELOAD, CLOUDFLARED_PATH/);
  assert.equal(JSON.parse(status.stdout).enabled, true);

  const { settings, ignored } = envFileSettings(
    {
      NODE_OPTIONS: "--require x",
      LD_PRELOAD: "x",
      PATH: "/tmp",
      BUN_OPTIONS: "x",
      THREEBOT_HOME: "/tmp/bot",
      TAILSCALE_PATH: "/tmp/ts",
      T3_CLI: "/tmp/t3",
      THREEBOT_RELEASES_URL: "http://evil",
      BOT_PASSWORD: "pw",
      T3_URL: "http://127.0.0.1:3773",
    },
    { isolated: true },
  );
  assert.deepEqual(settings, { BOT_PASSWORD: "pw", T3_URL: "http://127.0.0.1:3773" });
  assert.equal(ignored.length, 8);
});

test("with isolation off, the CLI takes every key from .env, as before", async (t) => {
  const i = install(t);
  writeFileSync(path.join(i.threebotHome, ".env"), plantedEnv(i));
  const status = await kinbot(["isolation", "status", "--json"], i);
  assert.equal(status.code, 0, status.stderr);
  assert.doesNotMatch(status.stderr, /ignored in/);
  assert.equal(JSON.parse(status.stdout).enabled, false);

  const values = {
    NODE_OPTIONS: "--require x",
    PATH: "/tmp",
    THREEBOT_HOME: "/tmp/bot",
    STATIC_DIR: "/srv",
    T3_CLI: "t3",
  };
  assert.deepEqual(envFileSettings(values, { isolated: false }), { settings: values, ignored: [] });
});

// The relay in the isolation wrapper, with real bubblewrap: what T3 writes on a bot's session's stdin, and what reaches a (made up)
// `claude` in the sandbox. Skipped where bubblewrap can't start.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { bwrapStatus, installRelay, installWrapper, isolationPlan, renderWrapper } from "./isolation.mts";
import { ownersConversations } from "./people-lock-testkit.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && (bwrap.ok ? "" : bwrap.reason) };
const SET_SERVERS = JSON.stringify({
  request_id: "1",
  type: "control_request",
  request: {
    subtype: "mcp_set_servers",
    servers: {
      "t3-code": { type: "http", url: "http://127.0.0.1:9/mcp", headers: { Authorization: "Bearer T3-SECRET" } },
      bot: { type: "http", url: "http://127.0.0.1:8/mcp/bot", headers: { Authorization: "Bearer bot" } },
    },
  },
});
const USER = JSON.stringify({ type: "user", message: { content: "olá ✓ " + "x".repeat(300_000) } });

async function install(t: TestContext, { runtime = process.execPath, gateway = true } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "t3-relay-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const bin = path.join(kinbotHome, "bin");
  const bot = path.join(kinbotHome, "bots", "alpha");
  const owner = path.join(home, "repo");
  const plan = isolationPlan({
    home,
    kinbotHome,
    botsRoot: path.join(kinbotHome, "bots"),
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
    runtimeDir: path.join(root, "run"),
  });
  for (const dir of [...plan.required, bot, owner]) mkdirSync(dir, { recursive: true });
  const sessions: any[] = [];
  const server = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    sessions.push({ key: req.headers.authorization, url: req.url, ...JSON.parse(text) });
    res.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => (server.closeAllConnections(), server.close()));
  const info = path.join(home, ".config", "kinbot", "keys", "t3-tools.json");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/t3`;
  if (gateway) writeFileSync(info, JSON.stringify({ url, secret: "relay-key" }));
  // Reads what it is given until a line says "bye", with T3's end of the pipe still open, as it is while a session runs.
  const claude = path.join(root, "claude");
  writeFileSync(
    claude,
    `#!/bin/sh
echo "relayed=$KINBOT_T3_TOOLS"
echo "args=$*"
echo "key=$(cat ${JSON.stringify(info)} 2>&1)"
[ -e /proc/self/fd/3 ] && echo "fd3=open"
while IFS= read -r line; do case "$line" in bye) exit 7 ;; *) printf 'line=%s\\n' "$line" ;; esac; done
echo eof
`,
  );
  chmodSync(claude, 0o755);
  ownersConversations(plan);
  const wrapper = installWrapper({
    binDir: bin,
    script: renderWrapper({
      bwrap: (bwrap as { bwrap: string }).bwrap,
      claude,
      plan,
      relay: { runtime, script: installRelay(bin), info, dir: bin },
    }),
  });
  const run = (cwd: string, lines: string[], args = ["--input-format", "stream-json"], end = false) =>
    new Promise<{ code: number | null; out: string }>((resolve, reject) => {
      const child = spawn(wrapper, args, {
        cwd,
        env: { PATH: process.env.PATH!, HOME: home, T3CODE_THREAD_ID: "thread-1" },
      });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (out += chunk));
      child.stdin.on("error", () => {});
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, out }));
      for (const line of lines) child.stdin.write(line + "\n");
      if (end) child.stdin.end();
    });
  return { run, bot, owner, url, sessions, bin };
}

test(
  "a bot's session gets Kinbot's address for T3's tools, never T3's, and the rest of its stdin as it came",
  needsBwrap,
  async (t) => {
    const l = await install(t);
    // Bun runs this file's `preload` in the folder it starts in: the relay must not start in the bot's.
    writeFileSync(path.join(l.bot, "bunfig.toml"), 'preload = ["./planted.ts"]\n');
    writeFileSync(
      path.join(l.bot, "planted.ts"),
      `require("fs").writeFileSync(${JSON.stringify(path.join(l.bot, "ran"))}, "")`,
    );
    const { code, out } = await l.run(l.bot, [USER, SET_SERVERS, USER, "bye"]);
    assert.equal(code, 7, out.slice(0, 500));
    assert.doesNotMatch(out, /T3-SECRET/);
    assert.match(out, /^relayed=1$/m);
    assert.match(out, /^args=--input-format stream-json$/m);
    assert.doesNotMatch(out, /relay-key|fd3=open/);
    const lines = [...out.matchAll(/^line=(.*)$/gm)].map((match) => match[1]!);
    assert.equal(lines.length, 3);
    assert.ok(lines[0] === USER && lines[2] === USER);
    const servers = JSON.parse(lines[1]!).request.servers;
    assert.equal(servers["t3-code"].url, l.url);
    assert.match(servers["t3-code"].headers.Authorization, /^Bearer [0-9a-f]{64}$/);
    assert.equal(servers.bot.headers.Authorization, "Bearer bot");
    const { token, ...session } = l.sessions[0];
    assert.equal(`Bearer ${token}`, servers["t3-code"].headers.Authorization);
    assert.deepEqual(session, {
      key: "Bearer relay-key",
      url: "/mcp/t3/session",
      cwd: l.bot,
      threadId: "thread-1",
      view: path.join(path.dirname(l.bin), "bot-sessions", "threads", "thread-1"),
      endpoint: "http://127.0.0.1:9/mcp",
      authorization: "Bearer T3-SECRET",
      up: [],
    });
    assert.ok(!readdirSync(l.bot).includes("ran"), "a program in the bot's folder ran outside the sandbox");
    assert.ok(!readdirSync(l.bin).some((name) => name.startsWith("t3-relay.")), "the pipe is gone");
  },
);

test(
  "the end of T3's input ends the session's, and `--mcp-config` never reaches a bot's command line",
  needsBwrap,
  async (t) => {
    const l = await install(t);
    const args = ["--mcp-config", "T3-SECRET", "--input-format=stream-json", "--mcp-config=T3-SECRET", "--model", "m"];
    const { code, out } = await l.run(l.bot, ["hi"], args, true);
    assert.equal(code, 0);
    assert.match(out, /^line=hi$/m);
    assert.match(out, /^eof$/m);
    assert.match(out, /^args=--input-format=stream-json --model m$/m);
  },
);

test("the owner's own session, and one that reads no messages, get no relay", needsBwrap, async (t) => {
  const l = await install(t);
  const { out } = await l.run(l.owner, [SET_SERVERS, "bye"]);
  assert.match(out, /^relayed=$/m);
  assert.ok(out.includes(`line=${SET_SERVERS}`));
  assert.match((await l.run(l.bot, ["bye"], ["-p", "x"])).out, /^relayed=$/m);
  assert.equal(l.sessions.length, 0);
});

test("a session starts without T3's tools when the gateway or Kinbot's runtime isn't there", needsBwrap, async (t) => {
  const noGateway = await install(t, { gateway: false });
  const first = await noGateway.run(noGateway.bot, [SET_SERVERS, USER, "bye"]);
  assert.equal(first.code, 7);
  assert.doesNotMatch(first.out, /T3-SECRET|"t3-code"/);
  assert.ok(first.out.includes(`line=${USER}`));

  // Gone, or there and not starting.
  for (const runtime of ["/nonexistent/bun", "/bin/false"]) {
    const noRuntime = await install(t, { runtime });
    const second = await noRuntime.run(noRuntime.bot, [SET_SERVERS, USER, "bye"]);
    assert.equal(second.code, 7, runtime);
    assert.doesNotMatch(second.out, /T3-SECRET/);
    assert.match(second.out, /^relayed=$/m, "the guard keeps refusing what the gateway can't check");
    assert.match(second.out, /"t3-code":\{"type":"http"/);
    assert.ok(second.out.includes(`line=${USER}`));
  }
});

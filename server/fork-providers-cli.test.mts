// fork: the CLI side of the providers API with fake programs: what is read from a login's output, the minimal environment,
// and a process that is stopped as a group. Nothing here runs a real `claude`, `codex` or installer.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  CliUnavailable,
  cliCan,
  cliEnv,
  parseSignIn,
  spawnProcess,
  startCli,
  stripAnsi,
  summarizeOutput,
} from "./fork-providers-cli.mts";

const CLAUDE_OUTPUT =
  "Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?z-abc_DEF-123\nPaste code here if prompted > ";
const CODEX_OUTPUT =
  "Starting local login server on http://localhost:1455.\nIf your browser did not open, navigate to this URL to authenticate:\n\nhttps://auth.openai.com/oauth/authorize?response_type=code&state=s3cret&scope=openid+profile\n";
const CODEX_DEVICE =
  "\nWelcome to Codex [v\u001b[90m0.173.0\u001b[0m]\n\n1. Open this link in your browser and sign in to your account\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n\n2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94mNHQ5-UIKOX\u001b[0m\n\nContinue only if you started this login in Codex.\n";

function temp(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "fork-providers-cli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  const script = (name: string, body: string) => {
    const file = path.join(bin, name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  };
  return { root, bin, script };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(check(), "timed out waiting");
};

test("a Claude login's link is read from its output, and only once the line is complete", () => {
  assert.deepEqual(parseSignIn(CLAUDE_OUTPUT), {
    url: "https://claude.ai/oauth/authorize?z-abc_DEF-123",
    userCode: null,
  });
  // A link cut in the middle of a read is not taken yet; it is once the process has ended.
  const cut = "visit:\nhttps://claude.ai/oauth/auth";
  assert.equal(parseSignIn(cut), null);
  assert.deepEqual(parseSignIn(cut, { final: true }), { url: "https://claude.ai/oauth/auth", userCode: null });
  assert.equal(parseSignIn("Opening browser to sign in…\n"), null);
});

test("a Codex login's link comes from stderr text, and a device login gives the code too", () => {
  assert.match(
    parseSignIn(CODEX_OUTPUT)!.url,
    /^https:\/\/auth\.openai\.com\/oauth\/authorize\?response_type=code&state=s3cret/,
  );
  assert.deepEqual(parseSignIn(CODEX_DEVICE, { device: true }), {
    url: "https://auth.openai.com/codex/device",
    userCode: "NHQ5-UIKOX",
  });
  // The device login isn't ready until the code is there.
  assert.equal(parseSignIn("1. Open\n   https://auth.openai.com/codex/device\n", { device: true }), null);
  assert.equal(stripAnsi("\u001b[94mhi\u001b[0m\r"), "hi");
});

test("why a CLI stopped never carries a link", () => {
  assert.equal(
    summarizeOutput(
      "visit:\nhttps://claude.ai/oauth/authorize?state=secret\nPaste code here if prompted > ",
      "stopped",
    ),
    "visit:",
  );
  assert.equal(summarizeOutput("Invalid code https://x.invalid/?state=1\n", "stopped"), "Invalid code");
  assert.equal(summarizeOutput("", "stopped"), "stopped");
});

test("only a driver's default instance has a CLI, and the environment holds no gateway secret", () => {
  assert.equal(cliCan("claudeAgent", "claudeAgent", "login"), true);
  assert.equal(cliCan("claudeAgent", "claudeAgent", "install"), true);
  assert.equal(cliCan("codex", "codex", "login"), true);
  assert.equal(cliCan("codex", "codex", "install"), false);
  assert.equal(cliCan("claudeAgent_work", "claudeAgent", "login"), false);
  assert.equal(cliCan("cursor", "cursor", "login"), false);
  const env = cliEnv({
    PATH: "/bin",
    HOME: "/home/x",
    T3_TOKEN: "t",
    BOT_PASSWORD: "p",
    BOT_MCP_TOKEN: "m",
    DISPLAY: ":0",
  });
  assert.deepEqual(env, { PATH: "/bin", HOME: "/home/x", TERM: "dumb", NO_COLOR: "1", BROWSER: "true" });
});

test("startCli refuses a missing program and a provider with no CLI", (t) => {
  const { root, bin } = temp(t);
  const options = { home: root, searchPath: bin, extraDirs: [] };
  assert.throws(
    () => startCli({ driver: "claudeAgent", kind: "login" }, options),
    (error: unknown) => error instanceof CliUnavailable && error.code === "not-installed",
  );
  assert.throws(
    () => startCli({ driver: "cursor", kind: "login" }, options),
    (error: unknown) => error instanceof CliUnavailable && error.code === "unavailable",
  );
  assert.throws(
    () => startCli({ driver: "codex", kind: "install" }, options),
    (error: unknown) => error instanceof CliUnavailable && error.code === "unavailable",
  );
});

test("a login takes the pasted code on stdin and ends with the CLI's own exit", async (t) => {
  const { root, bin, script } = temp(t);
  script(
    "claude",
    `printf 'visit:\\nhttps://claude.ai/oauth/authorize?fake=1\\nPaste code here > '\nread code\necho "$code" > "${root}/code"\necho done`,
  );
  const proc = startCli(
    { driver: "claudeAgent", kind: "login" },
    {
      home: root,
      searchPath: `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`,
      extraDirs: [],
      env: cliEnv({ HOME: root }),
    },
  );
  let output = "";
  proc.onOutput((text) => (output += text));
  await until(() => parseSignIn(output) !== null);
  proc.write("pasted-code\n");
  assert.equal((await proc.exited).code, 0);
  assert.equal(readFileSync(path.join(root, "code"), "utf8").trim(), "pasted-code");
});

test("stopping a login stops its helpers too, and a stopped one is not left behind", async (t) => {
  const { root, bin, script } = temp(t);
  // The helper outlives the program that started it, as a callback server would.
  script(
    "claude",
    `sleep 300 &\necho $! > "${root}/helper"\necho $$ > "${root}/main"\nprintf 'visit:\\nhttps://claude.ai/x\\n'\nwait`,
  );
  const proc = startCli(
    { driver: "claudeAgent", kind: "login" },
    {
      home: root,
      searchPath: `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`,
      extraDirs: [],
      env: cliEnv({ HOME: root }),
    },
  );
  await until(() => existsSync(path.join(root, "helper")) && existsSync(path.join(root, "main")));
  const [helper, main] = ["helper", "main"].map((name) => Number(readFileSync(path.join(root, name), "utf8")));
  assert.ok(alive(helper) && alive(main));
  await proc.kill();
  assert.equal(alive(main), false, "the program is gone");
  assert.equal(alive(helper), false, "its helper is gone");
});

test("a program that ignores the polite stop is killed after the grace period", async (t) => {
  const { root, bin, script } = temp(t);
  script("claude", `trap '' TERM\necho $$ > "${root}/main"\nwhile true; do sleep 1; done`);
  const proc = spawnProcess({
    command: path.join(bin, "claude"),
    args: [],
    env: cliEnv({ HOME: root }),
    cwd: root,
    killGraceMs: 150,
  });
  await until(() => existsSync(path.join(root, "main")));
  const pid = Number(readFileSync(path.join(root, "main"), "utf8"));
  await proc.kill();
  await until(() => !alive(pid));
});

test("a program that can't start reports it instead of throwing", async (t) => {
  const { root } = temp(t);
  const proc = spawnProcess({ command: path.join(root, "missing"), args: [], env: {}, cwd: root });
  const exit = await proc.exited;
  assert.ok(exit.error);
  assert.equal(exit.code, null);
});

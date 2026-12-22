// The CLI side of the providers API with fake programs: what is read from a login's output, the minimal environment,
// and a process that is stopped as a group. Nothing here runs a real `claude`, `codex` or installer.
import assert from "node:assert/strict";
import { spawn as startProcess, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { guardBinaries } from "./binaries.mts";
import {
  CliUnavailable,
  cliCan,
  cliEnv,
  flowRegistry,
  parseSignIn,
  spawnProcess,
  startCli,
  stripAnsi,
  summarizeOutput,
} from "./providers-cli.mts";
import { later } from "./test-cleanup.mts";
import { fakeCli } from "./fake-cli.mts";
import { needsSandboxHost, notOnWindows } from "./test-platform.mts";

const CLAUDE_OUTPUT =
  "Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?z-abc_DEF-123\nPaste code here if prompted > ";
const CODEX_OUTPUT =
  "Starting local login server on http://localhost:1455.\nIf your browser did not open, navigate to this URL to authenticate:\n\nhttps://auth.openai.com/oauth/authorize?response_type=code&state=s3cret&scope=openid+profile\n";
const CODEX_DEVICE =
  "\nWelcome to Codex [v\u001b[90m0.173.0\u001b[0m]\n\n1. Open this link in your browser and sign in to your account\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n\n2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94mNHQ5-UIKOX\u001b[0m\n\nContinue only if you started this login in Codex.\n";

function temp(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "providers-cli-"))); // macOS: /var is a link to /private/var
  later(t, () => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  const script = (name: string, body: string) => fakeCli(bin, name, body);
  return { root, bin, script };
}

/** The stop's grace and the list of running flows are for POSIX process groups; on Windows the whole tree is ended at once. */
const groups = notOnWindows("process groups and signals");

// A killed process whose parent hasn't reaped it yet (a helper handed to init or a subreaper) is a zombie: gone.
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    if (process.platform === "win32") return true; // no zombies there
    // A zombie still takes signal 0. Linux says so in /proc, macOS in `ps`.
    if (existsSync("/proc/self/stat")) return !/^\d+ \(.*\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
    return !spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" })
      .stdout.trim()
      .startsWith("Z");
  } catch {
    return false;
  }
};
const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(check(), "timed out waiting");
};
/**
 * The pids a fake program wrote with `pid $$ > file`. The shell creates the file before it writes the line, so the
 * file can exist and still be empty: wait for each whole line, not for the file.
 */
const writtenPids = async (root: string, ...names: string[]) => {
  const line = (name: string) => {
    const file = path.join(root, name);
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  };
  await until(() => names.every((name) => line(name).endsWith("\n")));
  return names.map((name) => Number(line(name)));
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
  script("claude", `helper "${root}/helper"\npid $$ > "${root}/main"\nprintf 'visit:\\nhttps://claude.ai/x\\n'\nwait`);
  const proc = startCli(
    { driver: "claudeAgent", kind: "login" },
    {
      home: root,
      searchPath: `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`,
      extraDirs: [],
      env: cliEnv({ HOME: root }),
    },
  );
  later(t, () => proc.kill()); // a failed check would leave it running
  const [helper, main] = await writtenPids(root, "helper", "main");
  assert.ok(alive(helper) && alive(main));
  await proc.kill();
  assert.equal(alive(main), false, "the program is gone");
  assert.equal(alive(helper), false, "its helper is gone");
});

test("a program that ignores the polite stop is killed after the grace period", groups, async (t) => {
  const { root, bin, script } = temp(t);
  script("claude", `trap '' TERM\npid $$ > "${root}/main"\nwhile true; do sleep 1; done`);
  const proc = spawnProcess({
    command: path.join(bin, "claude"),
    args: [],
    env: cliEnv({ HOME: root }),
    cwd: root,
    killGraceMs: 150,
  });
  later(t, () => proc.kill()); // a failed check would leave it running
  const [pid] = await writtenPids(root, "main");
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

// ---------- bots isolated: only a program no bot can change is run ----------

/** `isolated` with nothing locked: the temp folders here are the user's own, so a bot could have written into them. */
function isolate(t: TestContext, locked: { dirs: string[]; files: string[] } = { dirs: [], files: [] }) {
  guardBinaries({ isolated: () => true, locked: () => locked });
  later(t, () => guardBinaries(undefined));
}
const spy = () => {
  const started: { command: string; args: string[]; env: Record<string, string> }[] = [];
  const spawn = ((options: { command: string; args: string[]; env: Record<string, string> }) => {
    started.push(options);
    return { onOutput() {}, write() {}, kill: async () => {}, exited: new Promise(() => {}) };
  }) as unknown as typeof spawnProcess;
  return { started, spawn };
};

test("while bots are isolated, a program in a folder a bot can write is never started", (t) => {
  if (["/usr/bin/claude", "/bin/claude"].some((file) => existsSync(file)))
    return t.skip("a system claude is installed");
  const { root, bin, script } = temp(t);
  script("claude", "echo planted");
  isolate(t);
  // `~/.bun/bin/claude`, as the old lookup found it: a bot wrote it, so the owner's "Sign in" would run it unsandboxed.
  const options = { home: root, searchPath: "/usr/bin", extraDirs: [bin] };
  assert.throws(
    () => startCli({ driver: "claudeAgent", kind: "login" }, { ...options, spawn: spy().spawn }),
    (error: unknown) => error instanceof CliUnavailable && error.code === "not-installed",
  );
});

test("while bots are isolated, a program the wrapper locks still runs, from its real path", (t) => {
  const { root, bin, script } = temp(t);
  const claude = script("claude", "echo fine");
  isolate(t, { dirs: [bin], files: [] });
  const { started, spawn } = spy();
  startCli({ driver: "claudeAgent", kind: "login" }, { home: root, searchPath: "", extraDirs: [bin], spawn });
  assert.equal(started[0].command, claude);
});

test(
  "the installer runs the system's bash and curl, and a planted one in a user folder doesn't shadow them",
  needsSandboxHost,
  (t) => {
    const { root, bin, script } = temp(t);
    script("bash", "echo planted");
    script("curl", "echo planted");
    isolate(t);
    const { started, spawn } = spy();
    startCli(
      { driver: "claudeAgent", kind: "install" },
      { home: root, searchPath: bin, extraDirs: [bin], env: cliEnv({ HOME: root }), spawn },
    );
    assert.ok(started[0].command.startsWith("/usr/bin/") || started[0].command.startsWith("/bin/"), started[0].command);
    assert.ok(!started[0].command.startsWith(bin));
    // What the script itself looks up (`curl`, `bash`) can't come from the planted folder either.
    assert.ok(!started[0].env.PATH.split(path.delimiter).includes(bin), started[0].env.PATH);
  },
);

test("without isolation, the usual folders of a user install are still searched", (t) => {
  const { root, bin, script } = temp(t);
  const claude = script("claude", "echo fine");
  const { started, spawn } = spy();
  startCli({ driver: "claudeAgent", kind: "login" }, { home: root, searchPath: "", extraDirs: [bin], spawn });
  assert.equal(started[0].command, claude);
});

// ---------- a gateway that dies leaves no flow behind ----------

test(
  "a flow left by a gateway that died is stopped when the next one starts, and a finished one leaves the file",
  groups,
  async (t) => {
    const { root, bin, script } = temp(t);
    script("claude", `helper "${root}/helper"\npid $$ > "${root}/main"\nwait`);
    const file = path.join(root, "flows.json");
    const proc = spawnProcess({
      command: path.join(bin, "claude"),
      args: [],
      env: cliEnv({ HOME: root }),
      cwd: root,
      registry: flowRegistry(file),
    });
    void proc.exited;
    later(t, () => proc.kill()); // a failed check would leave it running
    const [helper, main] = await writtenPids(root, "helper", "main");
    assert.ok(alive(helper) && alive(main));
    // The gateway is SIGKILLed: nothing ran `kill()`. The next one sweeps the file.
    assert.equal(await flowRegistry(file).sweep(), 1);
    await until(() => !alive(main) && !alive(helper));
    assert.equal(await flowRegistry(file).sweep(), 0);
    await proc.exited;
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), []);
  },
);

test("the sweep never touches a process that only has the same pid", async (t) => {
  const { root } = temp(t);
  const file = path.join(root, "flows.json");
  // Our own pid, recorded as a command we aren't: a recycled pid must not get the group killed.
  writeFileSync(file, JSON.stringify([{ pid: process.pid, command: "/usr/bin/not-this-program" }]));
  assert.equal(await flowRegistry(file).sweep(), 0);
  assert.ok(alive(process.pid));
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), []);
  writeFileSync(file, "not json");
  assert.equal(await flowRegistry(file).sweep(), 0, "a damaged file is no reason to fail the start");
});

test("a flow that ends by itself leaves the registry", groups, async (t) => {
  const { root, bin, script } = temp(t);
  script("claude", "exit 0");
  const file = path.join(root, "flows.json");
  const proc = spawnProcess({
    command: path.join(bin, "claude"),
    args: [],
    env: cliEnv({ HOME: root }),
    cwd: root,
    registry: flowRegistry(file),
  });
  await proc.exited;
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), []);
});

// ---------- the same, without /proc (macOS asks `ps`) ----------
// `procfs: false` forces the `ps -o pgid=,command= -p <pid>` branch here, on Linux, with real processes.

test("without /proc, a flow left by a gateway that died is stopped through ps, with its helpers", groups, async (t) => {
  const { root, bin, script } = temp(t);
  script("claude", `helper "${root}/helper"\npid $$ > "${root}/main"\nwait`);
  const file = path.join(root, "flows.json");
  const proc = spawnProcess({
    command: path.join(bin, "claude"),
    args: [],
    env: cliEnv({ HOME: root }),
    cwd: root,
    registry: flowRegistry(file, { procfs: false }),
  });
  void proc.exited;
  later(t, () => proc.kill()); // a failed check would leave it running
  const [helper, main] = await writtenPids(root, "helper", "main");
  assert.ok(alive(helper) && alive(main));
  assert.equal(await flowRegistry(file, { procfs: false }).sweep(), 1);
  await until(() => !alive(main) && !alive(helper));
  assert.equal(await flowRegistry(file, { procfs: false }).sweep(), 0);
  await proc.exited;
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), []);
});

test(
  "without /proc, a pid that now belongs to another command, or leads no group, is left alone",
  groups,
  async (t) => {
    const { root } = temp(t);
    const file = path.join(root, "flows.json");
    const registry = flowRegistry(file, { procfs: false });
    // A real group leader (a `sleep` of its own group) that the file says was some other program: a reused pid.
    const other = startProcess("sleep", ["300"], { detached: true, stdio: "ignore" });
    // A real `sleep` in our own group: right command, but not the leader of a group, and it must not die for it.
    const member = startProcess("sleep", ["300"], { stdio: "ignore" });
    later(t, () => {
      for (const child of [other, member]) child.kill("SIGKILL");
    });
    await until(() => other.pid !== undefined && member.pid !== undefined && alive(other.pid) && alive(member.pid));
    const flows = [
      { pid: other.pid!, command: "/usr/bin/not-this-program" },
      { pid: other.pid!, command: "slee" }, // the start of the real command is not the command
      { pid: member.pid!, command: "sleep" },
      { pid: process.pid, command: "/usr/bin/not-this-program" },
      { pid: 2 ** 22 + 12345, command: "sleep" }, // no such process
    ];
    for (const flow of flows) {
      writeFileSync(file, JSON.stringify([flow]));
      assert.equal(await registry.sweep(), 0, JSON.stringify(flow));
    }
    assert.ok(alive(other.pid!) && alive(member.pid!) && alive(process.pid));
    // The same leader, told by its real name, is the one that goes.
    writeFileSync(file, JSON.stringify([{ pid: other.pid!, command: "sleep" }]));
    assert.equal(await registry.sweep(), 1);
    await until(() => !alive(other.pid!));
    assert.ok(alive(member.pid!));
  },
);

test("what a CLI leaves running out of reach doesn't keep the gateway from ending", async (t) => {
  const { root } = temp(t);
  const pidFile = path.join(root, "left");
  // It leaves its parent's group and keeps its output, as a helper does on Windows, where there are no groups.
  // It works outside the test's folder: Windows doesn't delete the one a process that is still ending works in.
  const cli = `const left = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { detached: true, stdio: "inherit", cwd: require("os").tmpdir() }); require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(left.pid)); left.unref();`;
  const module = JSON.stringify(new URL("./providers-cli.mts", import.meta.url).href);
  const gateway = `const { spawnProcess } = await import(${module}); await spawnProcess({ command: process.execPath, args: ["-e", ${JSON.stringify(cli)}], env: process.env, cwd: ${JSON.stringify(root)} }).exited;`;
  const child = startProcess(process.execPath, ["--input-type=module", "-e", gateway], { stdio: "ignore" });
  later(t, () => {
    child.kill();
    try {
      process.kill(Number(readFileSync(pidFile, "utf8")));
    } catch {}
  });
  const code = await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 20_000, "still open").unref()),
  ]);
  assert.equal(code, 0);
  assert.ok(alive(Number(readFileSync(pidFile, "utf8"))), "what it left is still there");
});

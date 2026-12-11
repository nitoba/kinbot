// Each of T3's Claude instances runs its own program inside the wrapper: the owner's second account is a script T3 knows by name.
// The wrapper, bubblewrap and the switch are the real ones; T3 is a fake that starts an instance as T3 does, by its Binary path.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { bwrapStatus, isolationPlan } from "./isolation.mts";
import { createIsolation } from "./isolation-control.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: bwrap.ok ? false : bwrap.reason };
const SECOND = "claude_secundario";

const program = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${text}\n`);
  chmodSync(file, 0o755);
  return file;
};

function setup(t: TestContext, second: Record<string, unknown> = { binaryPath: "claude-secondary" }) {
  const root = mkdtempSync(path.join(tmpdir(), "second-account-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const local = path.join(home, ".local", "bin");
  const bin = path.join(kinbotHome, "bin");
  // What a session runs on: which program, the account it found, and whether it is in the wrapper.
  program(
    path.join(local, "claude"),
    'echo "${CLAUDE_CONFIG_DIR:-main} $(cat "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/.credentials.json") ${KINBOT_ISOLATED:-loose} $*"',
  );
  const script = program(
    path.join(local, "claude-secondary"),
    'CLAUDE_CONFIG_DIR="$HOME/.claude-secondary" exec claude "$@"',
  );
  for (const [dir, account] of [
    [".claude", "FIRST"],
    [".claude-secondary", "SECOND"],
  ]) {
    mkdirSync(path.join(home, dir!), { recursive: true });
    writeFileSync(path.join(home, dir!, ".credentials.json"), account!);
  }
  const paths = {
    home,
    kinbotHome,
    botsRoot: path.join(kinbotHome, "bots"),
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
  };
  const bot = path.join(paths.botsRoot, "alpha");
  const work = path.join(home, "work");
  for (const dir of [bot, work, ...isolationPlan(paths).required]) mkdirSync(dir, { recursive: true });
  const instances: Record<string, any> = {
    claudeAgent: { driver: "claudeAgent" },
    [SECOND]: { driver: "claudeAgent", displayName: "Second", config: second },
  };
  const t3 = { refuseAfter: Infinity };
  const isolation = createIsolation({
    paths,
    rpc: async () => ({
      call: async (tag: string, payload: any) => {
        if (tag === "server.getSettings") return { providerInstances: structuredClone(instances) };
        if (t3.refuseAfter-- <= 0) throw new Error("T3 went away");
        const { instanceId, instance } = payload.providerInstanceMutation;
        instances[instanceId] = structuredClone(instance);
      },
    }),
    platform: "linux",
    // Kinbot's service has no `~/.local/bin` on its PATH.
    claudeSearchPath: "/usr/bin",
  });
  /** A session, as T3 starts one: the instance's Binary path, on T3's PATH. */
  const start = (id: string, { cwd = work, searchPath = `${local}:/usr/bin:/bin` } = {}) => {
    const run = spawnSync(instances[id].config?.binaryPath ?? "claude", ["-p", "hi there"], {
      cwd,
      encoding: "utf8",
      env: { HOME: home, PATH: searchPath },
    });
    return { status: run.status, out: run.stdout.trim(), err: run.stderr };
  };
  const account = (name: "FIRST" | "SECOND", where = "1") =>
    `${name === "FIRST" ? "main" : path.join(home, ".claude-secondary")} ${name} ${where} -p hi there`;
  return { home, local, bin, bot, work, script, instances, t3, isolation, start, account };
}

test(
  "a Claude T3 knows by name runs in the wrapper, on its own account: the owner's sessions and the bots'",
  needsBwrap,
  async (t) => {
    const s = setup(t);
    const before = structuredClone(s.instances);
    assert.equal(s.start(SECOND).out, s.account("SECOND", "loose"));
    assert.equal((await s.isolation.enable()).error, null);
    for (const cwd of [s.work, s.bot]) {
      const second = s.start(SECOND, { cwd });
      assert.equal(second.out, s.account("SECOND"), second.err);
      assert.match(s.start("claudeAgent", { cwd }).out, /FIRST 1 -p hi there$/);
    }
    // Again, and a gateway that starts again: still each its own.
    await s.isolation.enable();
    s.isolation.refresh();
    assert.equal(s.start(SECOND).out, s.account("SECOND"));
    await s.isolation.disable();
    assert.deepEqual(s.instances, before, "T3's instances are as they were");
  },
);

test("a Kinbot that already wrote the wrong Claude in the wrapper is right once it starts", needsBwrap, async (t) => {
  const s = setup(t);
  await s.isolation.enable();
  // What the version before left: the main Claude in the second account's wrapper, and the same in the saved state.
  const wrapper = s.instances[SECOND].config.binaryPath;
  const main = path.join(s.local, "claude");
  writeFileSync(wrapper, readFileSync(wrapper, "utf8").replace(/^CLAUDE=.*$/m, `CLAUDE='${main}'`));
  const stateFile = path.join(s.bin, "isolation-state.json");
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  state.wrappers[SECOND].claude = main;
  writeFileSync(stateFile, JSON.stringify(state));
  assert.match(s.start(SECOND).out, /FIRST/);
  s.isolation.refresh();
  assert.equal(s.start(SECOND).out, s.account("SECOND"));
  await s.isolation.disable();
  assert.deepEqual(s.instances[SECOND].config, { binaryPath: "claude-secondary" });
});

test("a Claude that isn't there starts no other one, and says so", needsBwrap, async (t) => {
  const s = setup(t);
  await s.isolation.enable();
  const gone = s.start(SECOND, { searchPath: "/usr/bin:/bin" });
  assert.equal(gone.status, 126);
  assert.match(gone.err, /claude-secondary, was not found on T3 Code's PATH/);
  assert.equal(gone.out, "");
  // One in the folder a session starts in, which a bot could write, is never it: T3 gives a bare "." on PATH too.
  program(path.join(s.bot, "claude-secondary"), "echo planted");
  assert.equal(s.start(SECOND, { cwd: s.bot, searchPath: ".::/usr/bin:/bin" }).status, 126);
  // A folder of that name isn't a program, and the next folder on PATH has it.
  mkdirSync(path.join(s.home, "other", "claude-secondary"), { recursive: true });
  const other = path.join(s.home, "other");
  assert.equal(s.start(SECOND, { searchPath: `${other}:${s.local}:/usr/bin:/bin` }).out, s.account("SECOND"));
  for (const [binaryPath, says] of [
    [path.join(s.home, "gone"), /Claude Code is not at .*gone/],
    ["./claude-secondary", /is not a full path/],
  ] as const) {
    s.instances[SECOND].config = { binaryPath };
    assert.equal((await s.isolation.enable()).error, null, "the other instances are isolated all the same");
    const run = s.start(SECOND, { cwd: s.bot });
    assert.equal(run.status, 126);
    assert.match(run.err, says);
    assert.match(s.start("claudeAgent").out, /FIRST/);
  }
});

test("a path with ~, a full path and a name with spaces each run what T3 has", needsBwrap, async (t) => {
  const s = setup(t);
  program(path.join(s.local, "my o'claude"), readFileSync(s.script, "utf8"));
  for (const binaryPath of ["~/.local/bin/claude-secondary", s.script, "my o'claude", " claude-secondary "]) {
    s.instances[SECOND].config = { binaryPath };
    await s.isolation.enable();
    const run = s.start(SECOND);
    assert.equal(run.out, s.account("SECOND"), `${binaryPath}: ${run.err}`);
    await s.isolation.disable();
    assert.deepEqual(s.instances[SECOND].config, { binaryPath });
  }
});

test("a Binary path that leads back to the wrapper doesn't run it from itself", needsBwrap, async (t) => {
  const s = setup(t);
  symlinkSync(path.join(s.bin, "kinbot-claude"), path.join(s.local, "claude-loop"));
  s.instances[SECOND].config = { binaryPath: "claude-loop" };
  await s.isolation.enable();
  const run = s.start(SECOND);
  assert.equal(run.status, 126);
  assert.match(run.err, /leads back to Kinbot's own wrapper/);
});

test(
  "a Binary path changed in T3 while bots are isolated is the one that runs, and comes back",
  needsBwrap,
  async (t) => {
    const s = setup(t);
    await s.isolation.enable();
    program(path.join(s.local, "claude-third"), "echo third ${KINBOT_ISOLATED:-loose}");
    s.instances[SECOND].config.binaryPath = "claude-third";
    assert.equal((await s.isolation.status()).active, false);
    s.isolation.refresh();
    assert.equal(s.start(SECOND).out, "third loose", "the owner's change stands until the switch goes on again");
    await s.isolation.enable();
    assert.equal(s.start(SECOND).out, "third 1");
    await s.isolation.disable();
    assert.deepEqual(s.instances[SECOND].config, { binaryPath: "claude-third" });
  },
);

test(
  "a T3 that goes away as the switch goes on, or a lost state file, doesn't lose the Binary path",
  needsBwrap,
  async (t) => {
    const s = setup(t, { binaryPath: "claude-secondary", launchArgs: "--x" });
    const { isolation } = s;
    await isolation.enable();
    rmSync(path.join(s.bin, "isolation-state.json"));
    await isolation.enable();
    assert.equal(s.start(SECOND).out, s.account("SECOND"));
    await isolation.disable();
    assert.deepEqual(s.instances[SECOND].config, { binaryPath: "claude-secondary", launchArgs: "--x" });

    // One taken (the second account's, put first), and nothing after it.
    const only = setup(t);
    const { claudeAgent } = only.instances;
    delete only.instances.claudeAgent;
    only.instances.claudeAgent = claudeAgent;
    only.t3.refuseAfter = 1;
    assert.match((await only.isolation.enable()).error ?? "", /T3 went away/);
    assert.match(only.instances[SECOND].config.binaryPath, /kinbot-claude-/, "left on the wrapper");
    only.t3.refuseAfter = Infinity;
    await only.isolation.enable();
    await only.isolation.disable();
    assert.deepEqual(only.instances[SECOND].config, { binaryPath: "claude-secondary" });
  },
);

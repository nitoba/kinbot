// (#78 review) The folder a bot's or a project's session starts in keeps its `.claude`, `.codex` and `.pi` where they are: `mv .claude
// .c2` took the hardening (and its deny list for T3's tools) out of the next session, which then read a `.claude` the bot wrote. What is
// in them stays writable at this layer (Claude's own sandbox and the `Edit` rules hold the hardening, which this test doesn't run). With
// real bubblewrap, in a temp HOME; nothing here touches the real one.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test, type TestContext } from "node:test";
import { bwrapStatus, installWrapper, isolationPlan, renderWrapper, type IsolationPaths } from "./isolation.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && (bwrap.ok ? "" : bwrap.reason) };

const OWN = {
  ".claude/settings.local.json": '{"hardening":1}',
  ".claude/settings.json": '{"project":1}',
  ".codex/config.toml": "bearer = 'OWN'\n",
  ".pi/mcp.json": '{"bearer":"OWN"}',
};

function install(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "own-hold-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = path.join(kinbotHome, "bots");
  const project = path.join(root, "project");
  const paths: IsolationPaths = {
    home,
    kinbotHome,
    botsRoot,
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
    runtimeDir: path.join(root, "run"),
    adoptedProjects: [project],
  };
  const plan = isolationPlan(paths);
  for (const dir of plan.required) mkdirSync(dir, { recursive: true });
  const alpha = path.join(botsRoot, "alpha");
  for (const dir of [alpha, project])
    for (const [name, text] of Object.entries(OWN)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), text);
    }
  writeFileSync(path.join(kinbotHome, ".vault-key"), "vault-key");
  return { root, home, kinbotHome, plan, alpha, project };
}

/** Runs `script` (sh) as Claude in a session the wrapper starts in `cwd`: what it printed. */
function session(l: ReturnType<typeof install>, cwd: string, script: string) {
  const fake = path.join(l.root, "fake-claude");
  writeFileSync(fake, `#!/bin/sh\n${script}\n`);
  chmodSync(fake, 0o755);
  const wrapper = installWrapper({
    binDir: path.join(l.kinbotHome, "bin"),
    script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: fake, plan: l.plan }),
  });
  const result = spawnSync(wrapper, [], { cwd, env: { PATH: process.env.PATH!, HOME: l.home }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout;
}

const TRIES = `
try() { if sh -c "$2" 2>/dev/null; then echo "$1: yes"; else echo "$1: no"; fi; }
try mv-claude 'mv .claude .c2'
try mv-codex 'mv .codex .x2'
try mv-pi 'mv .pi .p2'
try write-in-claude 'echo x > .claude/notes.md'
try write-own 'echo x > own.txt'
`;
const EXPECTED = ["mv-claude: no", "mv-codex: no", "mv-pi: no", "write-in-claude: yes", "write-own: yes"];

for (const [kind, folder] of [
  ["a bot's session", "alpha"],
  ["a session in a project a bot was made from", "project"],
] as const)
  test(`${kind} can't rename or rewrite its own .claude, .codex or .pi`, needsBwrap, (t) => {
    const l = install(t);
    const dir = l[folder];
    const out = session(l, dir, TRIES);
    assert.deepEqual(
      out.split("\n").filter((line) => line.includes(": ")),
      EXPECTED,
    );
    for (const [name, text] of Object.entries(OWN))
      assert.equal(readFileSync(path.join(dir, name), "utf8"), text, name);
    for (const moved of [".c2", ".x2", ".p2"]) assert.ok(!existsSync(path.join(dir, moved)), moved);
  });

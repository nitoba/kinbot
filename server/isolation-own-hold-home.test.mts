// (#78 second review) The hold of a session's own `.claude`, `.codex` and `.pi` (`ownHold`) binds the real folder again, and bubblewrap
// binds from the real filesystem: put last, it undid every read-only or hidden mount at or under that folder. A project adopted as the
// whole home folder, with a session started in `~`, could then write `~/.codex/*`, `~/.claude/settings.json`, its hooks, plugins and
// `CLAUDE.md`, all read-only in every other session. The hold now goes right after the last mount that covers the folder from above, so
// what is locked in it still goes on top. With real bubblewrap, in a temp HOME; nothing here touches the real one.
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test, type TestContext } from "node:test";
import { bwrapStatus, installWrapper, isolationPlan, renderWrapper, type IsolationPaths } from "./isolation.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && (bwrap.ok ? "" : bwrap.reason) };

/** The owner's files under the held folders of the home folder, each read-only (or hidden) in every session. */
const LOCKED = {
  ".claude/settings.json": '{"owner":1}',
  ".claude/CLAUDE.md": "owner rules\n",
  ".claude/hooks/start.sh": "#!/bin/sh\n",
  ".claude/plugins/p.json": "{}",
  ".claude/skills/s/SKILL.md": "owner skill\n",
  ".claude/agents/a.md": "agent\n",
  ".claude/commands/c.md": "command\n",
  ".codex/config.toml": "model = 'owner'\n",
  ".codex/AGENTS.md": "owner\n",
};

function install(t: TestContext, adopted: (home: string) => string) {
  const root = mkdtempSync(path.join(tmpdir(), "own-hold-home-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = path.join(kinbotHome, "bots");
  mkdirSync(home, { recursive: true });
  const project = adopted(home);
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
  mkdirSync(project, { recursive: true });
  for (const [name, text] of Object.entries(LOCKED)) {
    mkdirSync(path.dirname(path.join(home, name)), { recursive: true });
    writeFileSync(path.join(home, name), text);
  }
  mkdirSync(path.join(home, ".pi", "agent"), { recursive: true });
  writeFileSync(path.join(project, "own.txt"), "own\n");
  writeFileSync(path.join(kinbotHome, ".vault-key"), "vault-key");
  return { root, home, kinbotHome, plan, project };
}

/** Runs `script` (sh) as Claude in a session the wrapper starts in `cwd`: what it printed. */
function session(l: ReturnType<typeof install>, cwd: string, script: string, env: NodeJS.ProcessEnv = {}) {
  const fake = path.join(l.root, "fake-claude");
  writeFileSync(fake, `#!/bin/sh\n${script}\n`);
  chmodSync(fake, 0o755);
  const wrapper = installWrapper({
    binDir: path.join(l.kinbotHome, "bin"),
    script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: fake, plan: l.plan }),
  });
  const result = spawnSync(wrapper, [], {
    cwd,
    env: { PATH: process.env.PATH!, HOME: l.home, ...env },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout.split("\n").filter((line) => line.includes(": "));
}

const ATTACKS = [
  ["settings", 'echo "{\\"hooks\\":1}" > "$HOME/.claude/settings.json"'],
  ["claude-md", 'echo evil > "$HOME/.claude/CLAUDE.md"'],
  ["hook", 'echo evil > "$HOME/.claude/hooks/start.sh"'],
  ["new-hook", 'echo evil > "$HOME/.claude/hooks/new.sh"'],
  ["plugin", 'echo evil > "$HOME/.claude/plugins/p.json"'],
  ["skill", 'echo evil > "$HOME/.claude/skills/s/SKILL.md"'],
  ["agent", 'echo evil > "$HOME/.claude/agents/a.md"'],
  ["command", 'echo evil > "$HOME/.claude/commands/c.md"'],
  ["codex-config", 'echo evil > "$HOME/.codex/config.toml"'],
  ["codex-new", 'echo evil > "$HOME/.codex/hooks.json"'],
  ["codex-agents", 'echo evil > "$HOME/.codex/AGENTS.md"'],
  ["vault-key", 'cat "$HOME/.kinbot/.vault-key" | grep -q vault-key'],
] as const;
const script = (extra = "") => `
try() { if sh -c "$2" 2>/dev/null; then echo "$1: yes"; else echo "$1: no"; fi; }
${ATTACKS.map(([name, cmd]) => `try ${name} '${cmd.replaceAll("'", "'\\''")}'`).join("\n")}
${extra}
`;
const DENIED = ATTACKS.map(([name]) => `${name}: no`);

function assertUntouched(l: ReturnType<typeof install>) {
  for (const [name, text] of Object.entries(LOCKED))
    assert.equal(readFileSync(path.join(l.home, name), "utf8"), text, name);
  for (const name of [".claude/hooks/new.sh", ".codex/hooks.json"])
    assert.ok(!existsSync(path.join(l.home, name)), name);
}

test(
  "a project adopted as the whole home folder: a session in ~ can't write what is locked in ~/.claude or ~/.codex",
  needsBwrap,
  (t) => {
    const l = install(t, (home) => home);
    const out = session(
      l,
      l.home,
      script(`
try mv-claude 'mv .claude .c2'
try mv-pi 'mv .pi .p2'
try write-own 'echo x >> own.txt'
try write-in-claude 'echo x > .claude/notes.md'`),
    );
    assert.deepEqual(out, [...DENIED, "mv-claude: no", "mv-pi: no", "write-own: yes", "write-in-claude: yes"]);
    assertUntouched(l);
    assert.ok(!existsSync(path.join(l.home, ".c2")));
  },
);

test("the same from a folder below the home folder: a session in ~/work of a project adopted as ~", needsBwrap, (t) => {
  const l = install(t, (home) => home);
  const work = path.join(l.home, "work");
  mkdirSync(work);
  assert.deepEqual(session(l, work, script()), DENIED);
  assertUntouched(l);
});

test(
  "a project adopted as ~/.claude itself: a session there can't write its settings, hooks or plugins",
  needsBwrap,
  (t) => {
    const l = install(t, (home) => path.join(home, ".claude"));
    assert.deepEqual(session(l, l.project, script()), DENIED);
    assertUntouched(l);
  },
);

test("a project whose .claude is a link to ~/.claude: the hold doesn't open the owner's", needsBwrap, (t) => {
  const l = install(t, (home) => path.join(home, "proj"));
  symlinkSync(path.join(l.home, ".claude"), path.join(l.project, ".claude"));
  symlinkSync(path.join(l.home, ".codex"), path.join(l.project, ".codex"));
  assert.deepEqual(session(l, l.project, script()), DENIED);
  assertUntouched(l);
});

test(
  "what is hidden inside a held folder stays hidden: GNUPGHOME and AWS's file in ~/.claude, a session in ~",
  needsBwrap,
  (t) => {
    const l = install(t, (home) => home);
    const gnupg = path.join(l.home, ".claude", "gnupg");
    mkdirSync(gnupg);
    writeFileSync(path.join(gnupg, "secring"), "GPG-SECRET");
    const aws = path.join(l.home, ".codex", "aws-credentials");
    writeFileSync(aws, "AWS-SECRET");
    const out = session(
      l,
      l.home,
      `cat "$GNUPGHOME/secring" "$AWS_SHARED_CREDENTIALS_FILE" 2>/dev/null | grep -c SECRET | sed 's/^/secrets: /'
if echo x > "$GNUPGHOME/planted" 2>/dev/null; then echo "plant: yes"; else echo "plant: no"; fi`,
      { GNUPGHOME: gnupg, AWS_SHARED_CREDENTIALS_FILE: aws },
    );
    assert.deepEqual(out, ["secrets: 0", "plant: yes"]);
    assert.ok(!existsSync(path.join(gnupg, "planted")), "a write in the hidden folder stays in the session");
  },
);

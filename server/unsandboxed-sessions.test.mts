// (#165) which bots have an agent session outside the sandbox. A made-up /proc in a temp folder.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { testDir } from "./testdirs.mts";
import { programOf, unsandboxedSessions } from "./unsandboxed-sessions.mts";
import { needsSandboxHost } from "./test-platform.mts";

const UID = 1000;

function table() {
  const root = testDir("proc-");
  const reads: string[] = [];
  const add = (
    pid: number,
    {
      name,
      ppid = 1,
      uid = UID,
      cmd = [name],
      cwd,
      exe,
    }: { name: string; ppid?: number; uid?: number; cmd?: string[]; cwd?: string; exe?: string },
  ) => {
    const dir = path.join(root, String(pid));
    mkdirSync(dir);
    writeFileSync(path.join(dir, "comm"), `${name}\n`);
    writeFileSync(path.join(dir, "status"), `Name:\t${name}\nPPid:\t${ppid}\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`);
    writeFileSync(path.join(dir, "cmdline"), cmd.join("\0") + "\0");
    if (cwd) symlinkSync(cwd, path.join(dir, "cwd"));
    if (exe) symlinkSync(exe, path.join(dir, "exe"));
  };
  return { root, add, reads };
}
const bots = [
  { slug: "writer", name: "Writer", root: "/bots/writer" },
  { slug: "writer", name: "Writer", root: "/work/trees/writer-feature" }, // a git worktree of the same bot
  { slug: "coder", name: "Coder", root: "/work/project-a" },
];
const known = { claude: "/home/me/.local/share/claude/versions/2.1.3" };
const BWRAP = "/usr/bin/bwrap";

const list = (root: string, extra: Partial<Parameters<typeof unsandboxedSessions>[0]> = {}) =>
  unsandboxedSessions({ procRoot: root, uid: UID, known, bwrap: [BWRAP], bots, ...extra });

test("a session in a bot's folder or in one of its worktrees, with no wrapper's bwrap above it, is listed under the bot's name", async () => {
  const { root, add } = table();
  add(100, { name: "t3" });
  add(200, { name: "claude", ppid: 100, cmd: ["claude", "--print"], cwd: "/bots/writer/notes", exe: known.claude });
  add(210, { name: "claude", ppid: 100, cmd: ["claude"], cwd: "/work/trees/writer-feature/src", exe: known.claude });
  add(300, {
    name: "node",
    ppid: 100,
    cmd: ["node", "/x/node_modules/@anthropic-ai/claude-code/cli.js"],
    cwd: "/work/project-a",
    exe: "/usr/bin/node",
  });
  const sessions = await list(root);
  assert.deepEqual(
    sessions.map(({ slug, pid, program, own }) => [slug, pid, program, own]),
    [
      ["coder", 300, "claude", false],
      ["writer", 200, "claude", false],
      ["writer", 210, "claude", false],
    ],
  );
});

test("the other providers' programs count too: codex, opencode and kiro, started as binaries or as scripts", async () => {
  const { root, add } = table();
  add(100, { name: "t3code" });
  add(200, { name: "codex", ppid: 100, cmd: ["codex"], cwd: "/bots/writer", exe: "/usr/local/bin/codex" });
  add(210, {
    name: "node",
    ppid: 100,
    cmd: ["node", "/usr/lib/node_modules/@openai/codex/bin/codex.js"],
    cwd: "/bots/writer",
    exe: "/usr/bin/node",
  });
  add(220, {
    name: "opencode",
    ppid: 100,
    cmd: ["opencode", "serve"],
    cwd: "/bots/writer",
    exe: "/home/me/.opencode/bin/opencode",
  });
  add(230, {
    name: "kiro-cli",
    ppid: 100,
    cmd: ["kiro-cli", "chat"],
    cwd: "/work/project-a",
    exe: "/home/me/.local/bin/kiro-cli",
  });
  assert.deepEqual(
    (await list(root)).map(({ pid, program }) => [pid, program]),
    [
      [230, "kiro"],
      [200, "codex"],
      [210, "codex"],
      [220, "opencode"],
    ],
  );
});

test("a versioned release is found by its install path, by its folder, and by the script an interpreter runs", () => {
  const argv = ["x"];
  assert.equal(programOf({ exe: known.claude, argv, known }), "claude");
  assert.equal(
    programOf({ exe: "/home/me/.local/share/claude/versions/2.1.9", argv: ["2.1.9"], known }),
    "claude",
    "a version that isn't the known one",
  );
  assert.equal(
    programOf({ exe: `${known.claude} (deleted)`, argv, known }),
    "claude",
    "the file was replaced by an update while it runs",
  );
  assert.equal(programOf({ exe: "/usr/bin/bun", argv: ["bun", "/x/claude-code/cli.js"], known }), "claude");
  assert.equal(programOf({ exe: "/usr/bin/node", argv: ["node", "/home/me/project/server.js"], known }), null);
  assert.equal(programOf({ exe: "/usr/bin/vim", argv: ["vim", "claude.md"], known }), null);
});

test(
  "a session the wrapper started is not listed, but another program called bwrap above it (Flatpak's) does not make it sandboxed",
  needsSandboxHost,
  async () => {
    const { root, add } = table();
    add(100, { name: "t3" });
    add(150, { name: "bwrap", ppid: 100, exe: BWRAP });
    add(160, { name: "bwrap", ppid: 150, exe: BWRAP }); // the process the namespace makes
    add(200, { name: "claude", ppid: 160, cmd: ["claude"], cwd: "/bots/writer", exe: known.claude });
    assert.deepEqual(await list(root), []);
    const flatpak = table();
    flatpak.add(100, { name: "t3" });
    flatpak.add(150, { name: "bwrap", ppid: 100, exe: "/usr/libexec/flatpak-bwrap" });
    flatpak.add(200, { name: "claude", ppid: 150, cmd: ["claude"], cwd: "/bots/writer", exe: known.claude });
    assert.equal((await list(flatpak.root)).length, 1, "it is not the wrapper's bwrap");
    // A bwrap far above (a desktop's own sandbox) isn't this session's wrapper either.
    const far = table();
    far.add(50, { name: "bwrap", exe: BWRAP });
    far.add(51, { name: "bash", ppid: 50 });
    far.add(52, { name: "bash", ppid: 51 });
    far.add(53, { name: "bash", ppid: 52 });
    far.add(54, { name: "bash", ppid: 53 });
    far.add(55, { name: "t3", ppid: 54 });
    far.add(200, { name: "claude", ppid: 55, cmd: ["claude"], cwd: "/bots/writer", exe: known.claude });
    assert.equal((await list(far.root)).length, 1);
  },
);

test("a session you started yourself (no T3 Code above it) is marked as yours, not as a bot's thread", async () => {
  const { root, add } = table();
  add(10, { name: "t3" });
  add(20, { name: "zsh" });
  add(200, { name: "claude", ppid: 10, cmd: ["claude"], cwd: "/bots/writer", exe: known.claude });
  add(210, { name: "claude", ppid: 20, cmd: ["claude"], cwd: "/work/project-a", exe: known.claude });
  assert.deepEqual(
    (await list(root)).map(({ slug, own }) => [slug, own]),
    [
      ["coder", true],
      ["writer", false],
    ],
  );
});

test("the user's own agent elsewhere, another user's, and other programs in a bot's folder are not a bot's session", async () => {
  const { root, add } = table();
  add(200, { name: "claude", cmd: ["claude"], cwd: "/home/me/code", exe: known.claude }); // not in a bot's folder
  add(210, { name: "claude", uid: 0, cmd: ["claude"], cwd: "/bots/writer" }); // another user
  add(220, { name: "bash", cmd: ["bash"], cwd: "/bots/writer" }); // a shell
  add(230, { name: "vim", cmd: ["vim"], cwd: "/bots/writer", exe: "/usr/bin/vim" });
  add(240, { name: "node", cmd: ["node", "server.js"], cwd: "/bots/writer", exe: "/usr/bin/node" }); // a dev server
  assert.deepEqual(await list(root), []);
});

test("a name no agent has is not read any further: the table costs a few small reads", async () => {
  const { root, add } = table();
  add(100, { name: "systemd" });
  for (let pid = 300; pid < 330; pid++) add(pid, { name: "bash", ppid: 100, cmd: ["bash"], cwd: "/bots/writer" });
  // Anything past `comm` of these would throw (no `status`): they never get there.
  for (let pid = 300; pid < 330; pid++) writeFileSync(path.join(root, String(pid), "status"), "garbage");
  assert.deepEqual(await list(root), []);
});

test("a process that ends while the table is read, or no table at all, lists nothing and throws nothing", async () => {
  const { root, add } = table();
  add(200, { name: "claude", cmd: ["claude"], cwd: "/bots/writer", exe: known.claude });
  mkdirSync(path.join(root, "999")); // no comm: it ended
  assert.equal((await list(root)).length, 1);
  assert.deepEqual(await list(path.join(root, "nope")), []);
});

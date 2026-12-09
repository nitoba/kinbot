// which bots have a Claude Code session outside the sandbox. A made-up /proc in a temp folder.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { testDir } from "./fork-testdirs.mts";
import { unsandboxedSessions } from "./unsandboxed-sessions.mts";

const UID = 1000;

function table() {
  const root = testDir("proc-");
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
    writeFileSync(path.join(dir, "status"), `Name:\t${name}\nPPid:\t${ppid}\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`);
    writeFileSync(path.join(dir, "cmdline"), cmd.join("\0") + "\0");
    if (cwd) symlinkSync(cwd, path.join(dir, "cwd"));
    if (exe) symlinkSync(exe, path.join(dir, "exe"));
  };
  return { root, add };
}
const bots = [
  { slug: "writer", name: "Writer", root: "/bots/writer" },
  { slug: "coder", name: "Coder", root: "/work/project-a" },
];
const claude = ["/home/me/.local/bin/claude"];

test("a Claude session in a bot's folder with no bwrap above it is listed, under the bot's name", async () => {
  const { root, add } = table();
  add(100, { name: "t3" });
  add(200, { name: "claude", ppid: 100, cmd: ["claude", "--print"], cwd: "/bots/writer/notes", exe: claude[0] });
  add(300, { name: "node", ppid: 100, cmd: ["node", "/x/claude"], cwd: "/work/project-a" });
  assert.deepEqual(await unsandboxedSessions({ procRoot: root, uid: UID, claude, bots }), [
    { slug: "coder", name: "Coder", pids: [300] },
    { slug: "writer", name: "Writer", pids: [200] },
  ]);
});

test("a session the wrapper started (bwrap above it, at any depth) is not listed", async () => {
  const { root, add } = table();
  add(100, { name: "t3" });
  add(150, { name: "bwrap", ppid: 100 });
  add(160, { name: "bash", ppid: 150 });
  add(200, { name: "claude", ppid: 160, cmd: ["claude"], cwd: "/bots/writer", exe: claude[0] });
  assert.deepEqual(await unsandboxedSessions({ procRoot: root, uid: UID, claude, bots }), []);
});

test("the user's own Claude Code, another user's, and other programs in a bot's folder are not a bot's session", async () => {
  const { root, add } = table();
  add(200, { name: "claude", cmd: ["claude"], cwd: "/home/me/code", exe: claude[0] }); // not in a bot's folder
  add(210, { name: "claude", uid: 0, cmd: ["claude"], cwd: "/bots/writer" }); // another user
  add(220, { name: "bash", cmd: ["bash"], cwd: "/bots/writer" }); // a shell
  add(230, { name: "vim", cmd: ["vim"], cwd: "/bots/writer", exe: "/usr/bin/vim" });
  assert.deepEqual(await unsandboxedSessions({ procRoot: root, uid: UID, claude, bots }), []);
});

test("a process that ends while the table is read, or no table at all, lists nothing and throws nothing", async () => {
  const { root, add } = table();
  add(200, { name: "claude", cmd: ["claude"], cwd: "/bots/writer" });
  mkdirSync(path.join(root, "999")); // no status: it ended
  assert.equal((await unsandboxedSessions({ procRoot: root, uid: UID, claude, bots })).length, 1);
  assert.deepEqual(await unsandboxedSessions({ procRoot: path.join(root, "nope"), uid: UID, claude, bots }), []);
});

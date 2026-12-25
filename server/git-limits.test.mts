import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { runGit } from "./adopted-bots.mts";
import { GIT_MEMORY_KB, limitedGit } from "./git-limits.mts";
import { safeGit } from "./safe-git.mts";

const onLinux = { skip: process.platform !== "linux" };
function repo(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "git-limits-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", dir]);
  return dir;
}
/** A file that says it is bigger than the limit, and takes no room on the disk. */
const big = (file: string) => {
  writeFileSync(file, "");
  truncateSync(file, 1.5 * GIT_MEMORY_KB * 1024);
};

test("git stops at its own limit of memory, in a bot's repository and in a project", onLinux, async (t) => {
  const dir = repo(t);
  big(path.join(dir, ".git", "refs", "heads", "big"));
  await assert.rejects(safeGit(dir, ["rev-parse", "--verify", "refs/heads/big"]), (error: { stderr?: string }) =>
    /out of memory/i.test(error.stderr ?? ""),
  );
  await assert.rejects(runGit(dir, ["rev-parse", "--verify", "refs/heads/big"]), /out of memory/i);
});

test("a limited git is git: its answer, its status, its input, and one that isn't there", onLinux, async (t) => {
  const dir = repo(t);
  assert.equal((await safeGit(dir, ["rev-parse", "--git-dir"])).trim(), path.join(dir, ".git"));
  assert.equal((await safeGit(dir, ["hash-object", "--stdin"], { input: "a b\n" })).trim().length, 40);
  await assert.rejects(
    runGit(dir, ["rev-parse", "--verify", "nothing"]),
    (error: { code?: unknown }) => error.code === 128,
  );
  await assert.rejects(
    runGit(path.join(dir, "it's not here $(x)"), ["status"]),
    (error: { code?: unknown }) => error.code === 128,
  );
  const { command, args } = limitedGit("no-such-git", ["status"]);
  assert.equal(spawnSync(command, args).status, 127);
  const before = process.env.PATH;
  process.env.PATH = "/nonexistent";
  t.after(() => void (process.env.PATH = before));
  await assert.rejects(safeGit(dir, ["status"]), (error: { code?: unknown }) => error.code === "ENOENT");
});

test("where the system has no such limit, git starts as it did", () => {
  for (const platform of ["darwin", "win32"] as const)
    assert.deepEqual(limitedGit("git", ["status"], platform), { command: "git", args: ["status"] });
});

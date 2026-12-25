import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { gitRepo, runGit } from "./adopted-bots.mts";
import { GIT_MEMORY_KB, limitedGit } from "./git-limits.mts";
import { commitAll, safeGit } from "./safe-git.mts";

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

test("git out of memory is an error, and never a folder with no repository or no commit", onLinux, async (t) => {
  const dir = repo(t);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
  git("commit", "-q", "--allow-empty", "-m", "x");
  const branch = path.join(dir, String(git("symbolic-ref", "HEAD")).trim().replace(/^/, ".git/"));
  const commit = readFileSync(branch);
  big(branch);
  writeFileSync(path.join(dir, "a"), "a\n");
  await assert.rejects(commitAll(dir, "y"), /./);
  assert.equal(statSync(branch).size, 1.5 * GIT_MEMORY_KB * 1024, "the branch is left as it was");
  writeFileSync(branch, commit);
  big(path.join(dir, ".git", "commondir"));
  await assert.rejects(gitRepo(dir), /Couldn't read this project's git repo/);
  rmSync(path.join(dir, ".git"), { recursive: true });
  assert.equal(await gitRepo(dir), null);
});

test("a lower limit that is there already stays, a hard one or not", onLinux, () => {
  const { command, args } = limitedGit("sh", ["-c", "ulimit -S -d; ulimit -H -d"]);
  const under = (before: string) =>
    execFileSync("/bin/sh", ["-c", `${before}; exec "$0" "$@"`, command, ...args], { encoding: "utf8" }).split("\n");
  const own = String(GIT_MEMORY_KB);
  assert.deepEqual(under(":").slice(0, 2), [own, own]);
  assert.deepEqual(under("ulimit -d 300000").slice(0, 2), ["300000", "300000"]);
  assert.equal(under("ulimit -S -d 300000")[0], "300000");
});

test("an error says what git said, and never how it was started", onLinux, async (t) => {
  const dir = repo(t);
  for (const git of [safeGit, runGit])
    await assert.rejects(git(dir, ["rev-parse", "--verify", "nothing"]), {
      message: "fatal: Needed a single revision",
    });
  big(path.join(dir, ".git", "commondir"));
  await assert.rejects(gitRepo(dir), /^Error: Couldn't read this project's git repo: fatal: [Oo]ut of memory[^\n]*$/);
});

test("a commit stops when git can't say how the repository keeps things, and guesses nothing", onLinux, async (t) => {
  for (const what of ["--show-object-format", "--show-ref-format", "symbolic-ref"]) {
    const dir = repo(t);
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    writeFileSync(
      path.join(bin, "git"),
      `#!/bin/sh\ncase " $* " in *" ${what} "*) exit 128;; esac\nexec ${real} "$@"\n`,
      { mode: 0o755 },
    );
    writeFileSync(path.join(dir, "a"), "a\n");
    const before = process.env.PATH;
    process.env.PATH = `${bin}:${before}`;
    try {
      await assert.rejects(commitAll(dir, "x"), { message: "git stopped (128)" }, what);
    } finally {
      process.env.PATH = before;
    }
    assert.equal(await commitAll(dir, "x"), true, "and goes on when it can");
  }
});

// fork (#116 review): the gateway runs git as the owner in a repository the bot can write. A bot that plants hooks, fsmonitor, a
// clean filter (in the config, in an included file, turned on from `.gitattributes` or `.git/info/attributes`), signing with a
// program of its own, or a `core.worktree` pointing at the owner's files must get nothing run and nothing of the owner's copied.
// Before the fix (porcelain `git add` / `git commit --no-verify`) the markers below were made: fsmonitor and post-commit, measured.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  ftruncateSync,
  lstatSync,
  openSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { commitBotState, commitFiles, ensureBotGitRepo, isGitRepo } from "./bot-git.mts";
import { MAX_FILE_BYTES, UnsafeRepository, worktreesOf } from "./fork-safe-git.mts";

function plainGit(cwd: string, ...args: string[]) {
  const result = spawnSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

/** A bot repository with one commit, and a folder outside it standing for the owner's files. */
function hostileRepo(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "fork-safe-git-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bot = path.join(root, "bot");
  const owner = path.join(root, "owner");
  const marks = path.join(root, "marks");
  mkdirSync(bot);
  mkdirSync(owner);
  mkdirSync(marks);
  writeFileSync(path.join(owner, "secret.txt"), "OWNER-SECRET-VALUE\n");
  writeFileSync(path.join(bot, "AGENTS.md"), "# bot\n");
  plainGit(bot, "init", "-q", "-b", "main");
  plainGit(bot, "add", "-A");
  plainGit(bot, "commit", "-q", "-m", "first");
  // Everything a bot can write with the Write tool: a program for each way git could run one.
  const script = (name: string) => {
    const file = path.join(root, `${name}.sh`);
    writeFileSync(file, `#!/bin/sh\ntouch ${path.join(marks, name)}\ncat\n`);
    chmodSync(file, 0o755);
    return file;
  };
  const hooks = path.join(bot, ".git", "hooks");
  for (const hook of [
    "pre-commit",
    "commit-msg",
    "post-commit",
    "post-index-change",
    "reference-transaction",
    "pre-auto-gc",
  ])
    writeFileSync(path.join(hooks, hook), `#!/bin/sh\ntouch ${path.join(marks, hook)}\n`, { mode: 0o755 });
  const hooksPath = path.join(root, "hooks-elsewhere");
  mkdirSync(hooksPath);
  writeFileSync(path.join(hooksPath, "post-commit"), `#!/bin/sh\ntouch ${path.join(marks, "hooksPath")}\n`, {
    mode: 0o755,
  });
  const included = path.join(root, "included.gitconfig");
  writeFileSync(included, `[filter "inc"]\n\tclean = ${script("include-filter")}\n`);
  writeFileSync(
    path.join(bot, ".git", "config"),
    readFileSync(path.join(bot, ".git", "config"), "utf8") +
      [
        `[core]\n\tfsmonitor = ${script("fsmonitor")}\n\thooksPath = ${hooksPath}\n\tworktree = ${owner}\n`,
        `[filter "evil"]\n\tclean = ${script("clean-filter")}\n\tprocess = ${script("process-filter")}\n\trequired = true\n`,
        `[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = ${script("gpg")}\n`,
        `[gc]\n\tauto = 1\n[include]\n\tpath = ${included}\n`,
      ].join(""),
  );
  writeFileSync(path.join(bot, ".gitattributes"), "* filter=evil\n");
  writeFileSync(path.join(bot, ".git", "info", "attributes"), "* filter=inc\n");
  return { root, bot, owner, marks };
}

const marksMade = (marks: string) => spawnSync("ls", [marks], { encoding: "utf8" }).stdout.trim();

test("the gateway's git runs nothing a bot planted in its repository, and copies none of the owner's files", async (t) => {
  const { bot, marks } = hostileRepo(t);
  mkdirSync(path.join(bot, ".claude"));
  writeFileSync(path.join(bot, ".claude", "settings.json"), '{"disableAllHooks":true}\n');
  assert.equal(await commitFiles(bot, [path.join(".claude", "settings.json")], "settings"), true);
  writeFileSync(path.join(bot, "memory.md"), "remembered\n");
  assert.equal(await commitBotState(bot, "handoff"), true);
  assert.deepEqual((await ensureBotGitRepo(bot)).committed, false);
  assert.equal(marksMade(marks), "", "no hook, fsmonitor, filter, signing program or auto gc ran");
  // What was committed is the bytes in the bot's folder, not a filter's output, and not the owner's folder (`core.worktree`).
  assert.equal(plainGit(bot, "--work-tree", bot, "show", "HEAD:memory.md"), "remembered");
  assert.equal(plainGit(bot, "show", "HEAD:.claude/settings.json"), '{"disableAllHooks":true}');
  assert.doesNotMatch(plainGit(bot, "ls-tree", "-r", "--name-only", "HEAD"), /secret\.txt/);
});

test("a link is committed as a link: the owner's file it points to never enters the bot's repository", async (t) => {
  const { bot, owner } = hostileRepo(t);
  symlinkSync(path.join(owner, "secret.txt"), path.join(bot, "leak.txt"));
  symlinkSync(owner, path.join(bot, "ownerdir"));
  assert.equal(await commitBotState(bot, "links"), true);
  const tree = plainGit(bot, "ls-tree", "HEAD");
  assert.match(tree, /^120000 blob \S+\tleak\.txt$/m);
  assert.match(tree, /^120000 blob \S+\townerdir$/m);
  const all = plainGit(bot, "cat-file", "--batch-all-objects", "--batch-check=%(objectname)").split("\n");
  for (const id of all) assert.doesNotMatch(plainGit(bot, "cat-file", "-p", id), /OWNER-SECRET-VALUE/);
  // A file the bot names for the gateway to commit, behind a folder link, is skipped alone.
  assert.equal(await commitFiles(bot, [path.join("ownerdir", "secret.txt"), "AGENTS.md"], "through a link"), false);
});

test("a .git that isn't a plain folder is refused, so a bot can't point the gateway at another repository", async (t) => {
  const { root, bot } = hostileRepo(t);
  const other = path.join(root, "other");
  mkdirSync(other);
  plainGit(other, "init", "-q", "-b", "main");
  writeFileSync(path.join(other, "x"), "x");
  plainGit(other, "add", "-A");
  plainGit(other, "commit", "-q", "-m", "owner's");
  const before = plainGit(other, "rev-parse", "HEAD");
  rmSync(path.join(bot, ".git"), { recursive: true, force: true });
  writeFileSync(path.join(bot, ".git"), `gitdir: ${path.join(other, ".git")}\n`);
  assert.equal(await isGitRepo(bot), false);
  await assert.rejects(ensureBotGitRepo(bot));
  await assert.rejects(commitBotState(bot, "x"));
  assert.equal(await commitFiles(bot, ["AGENTS.md"], "x"), false);
  rmSync(path.join(bot, ".git"));
  symlinkSync(path.join(other, ".git"), path.join(bot, ".git"));
  await assert.rejects(commitBotState(bot, "x"));
  assert.equal(plainGit(other, "rev-parse", "HEAD"), before, "the other repository is untouched");
});

test("commitFiles commits a file the bot's .gitignore names, and skips a missing one without dropping the rest", async (t) => {
  const { bot } = hostileRepo(t);
  writeFileSync(path.join(bot, ".gitignore"), "opencode.json\n");
  writeFileSync(path.join(bot, "opencode.json"), "{}\n");
  assert.equal(await commitFiles(bot, ["opencode.json", "missing.json"], "tools"), true);
  assert.equal(plainGit(bot, "show", "HEAD:opencode.json"), "{}");
  assert.ok(!existsSync(path.join(bot, "missing.json")));
});

test("worktreesOf lists a bot repository's other worktrees", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "fork-safe-git-wt-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bot = path.join(root, "bot");
  mkdirSync(bot);
  writeFileSync(path.join(bot, "AGENTS.md"), "# bot\n");
  plainGit(bot, "init", "-q", "-b", "main");
  plainGit(bot, "add", "-A");
  plainGit(bot, "commit", "-q", "-m", "first");
  const worktree = path.join(root, "wt");
  plainGit(bot, "worktree", "add", "-q", worktree);
  assert.deepEqual(await worktreesOf(bot), [worktree]);
});

/** A plain repository with one commit at `root/name`: the owner's, which a bot aims the gateway's git at. */
function ownerRepo(root: string, name = "victim") {
  const repo = path.join(root, name);
  mkdirSync(repo);
  writeFileSync(path.join(repo, "a"), "1");
  plainGit(repo, "init", "-q", "-b", "main");
  plainGit(repo, "add", "-A");
  plainGit(repo, "commit", "-q", "-m", "owner's");
  return { repo, head: plainGit(repo, "rev-parse", "main") };
}

// fork (#116 review, round 2): `GIT_DIR` alone still has git read `.git/commondir`; a bot that named the owner's repository there had
// the gateway's `update-ref` move the owner's `main` (probe `commondir`). Same with `.git/refs` a link into the owner's repository and
// alternates so the commit's parent is found (probe2 `refsdir`), and a link at `refs/heads/main` or `HEAD`.
test("a .git that sends git to another repository (commondir, linked refs, alternates) is refused, the other left alone", async (t) => {
  const plants: [string, (bot: string, victim: string) => void][] = [
    [
      "commondir",
      (bot, victim) => writeFileSync(path.join(bot, ".git", "commondir"), `${path.join(victim, ".git")}\n`),
    ],
    [
      "refs a link, with alternates",
      (bot, victim) => {
        rmSync(path.join(bot, ".git", "refs"), { recursive: true });
        symlinkSync(path.join(victim, ".git", "refs"), path.join(bot, ".git", "refs"));
        writeFileSync(
          path.join(bot, ".git", "objects", "info", "alternates"),
          `${path.join(victim, ".git", "objects")}\n`,
        );
      },
    ],
    [
      "refs a link",
      (bot, victim) => {
        rmSync(path.join(bot, ".git", "refs"), { recursive: true });
        symlinkSync(path.join(victim, ".git", "refs"), path.join(bot, ".git", "refs"));
      },
    ],
    [
      "HEAD a link",
      (bot, victim) => {
        rmSync(path.join(bot, ".git", "HEAD"));
        symlinkSync(path.join(victim, ".git", "HEAD"), path.join(bot, ".git", "HEAD"));
      },
    ],
  ];
  for (const [name, plant] of plants) {
    const { root, bot } = hostileRepo(t);
    const victim = ownerRepo(root);
    plant(bot, victim.repo);
    writeFileSync(path.join(bot, "b"), "evil");
    await assert.rejects(commitBotState(bot, "m"), UnsafeRepository, name);
    assert.equal(await commitFiles(bot, ["b"], "m"), false, name);
    assert.equal(plainGit(victim.repo, "rev-parse", "main"), victim.head, `${name}: the owner's branch didn't move`);
  }
});

// fork (#116 review, round 2): `update-ref` appends to `.git/logs/...` and follows a link there (probe `reflog`).
test("a link in .git/logs is refused: the reflog appends to none of the owner's files", async (t) => {
  const { root, bot } = hostileRepo(t);
  const outside = path.join(root, "owner-file.txt");
  writeFileSync(outside, "ORIGINAL\n");
  for (const log of [path.join("logs", "HEAD"), path.join("logs", "refs", "heads", "main")]) {
    rmSync(path.join(bot, ".git", log), { force: true });
    symlinkSync(outside, path.join(bot, ".git", log));
  }
  writeFileSync(path.join(bot, "b"), "x");
  await assert.rejects(commitBotState(bot, "m"));
  assert.equal(readFileSync(outside, "utf8"), "ORIGINAL\n");
  // A link to a folder (no file of its own) is refused the same.
  rmSync(path.join(bot, ".git", "logs"), { recursive: true });
  mkdirSync(path.join(root, "owner-logs"));
  symlinkSync(path.join(root, "owner-logs"), path.join(bot, ".git", "logs"));
  await assert.rejects(commitBotState(bot, "m"));
  // Without the links, the commit goes through and writes no reflog of its own.
  rmSync(path.join(bot, ".git", "logs"));
  assert.equal(await commitBotState(bot, "m"), true);
  assert.equal(existsSync(path.join(bot, ".git", "logs")), false, "core.logAllRefUpdates=false, no -m");
});

// fork (#116 review, round 2): a file read whole whatever its size: a 3 GiB sparse one (free to make) had the gateway OOM-killed, and
// the autocommit tried again every turn (probe `big`).
test("a file over the cap is not read: left as the index has it, the rest committed", async (t) => {
  const { bot } = hostileRepo(t);
  writeFileSync(path.join(bot, "tracked.bin"), "small\n");
  assert.equal(await commitBotState(bot, "small"), true);
  for (const name of ["tracked.bin", "new.bin"]) {
    const fd = openSync(path.join(bot, name), "w");
    ftruncateSync(fd, MAX_FILE_BYTES + 4096);
    closeSync(fd);
  }
  writeFileSync(path.join(bot, "note.md"), "kept\n");
  const before = process.memoryUsage().rss;
  assert.equal(await commitBotState(bot, "big"), true);
  assert.ok(process.memoryUsage().rss - before < MAX_FILE_BYTES, "the big files were never read");
  const tree = plainGit(bot, "ls-tree", "-r", "--name-only", "HEAD").split("\n");
  assert.ok(tree.includes("note.md"));
  assert.ok(!tree.includes("new.bin"), "an untracked big file stays out");
  assert.equal(plainGit(bot, "show", "HEAD:tracked.bin"), "small", "a tracked big file keeps its last committed bytes");
  assert.equal(await commitFiles(bot, ["new.bin"], "big"), false);
});

// fork (#116 review, round 2): git lists a worktree from `.git/worktrees/<name>/gitdir`, which the bot writes; naming the owner's home
// there put it on the wrapper's list (probe `wt`).
test("worktreesOf leaves out a worktree the bot only wrote a record for", async (t) => {
  const { root, bot } = hostileRepo(t);
  const home = path.join(root, "home");
  mkdirSync(path.join(home, ".git"), { recursive: true });
  const record = path.join(bot, ".git", "worktrees", "x");
  mkdirSync(record, { recursive: true });
  writeFileSync(path.join(record, "gitdir"), `${path.join(home, ".git")}\n`);
  writeFileSync(path.join(record, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(path.join(record, "commondir"), "../..\n");
  assert.deepEqual(await worktreesOf(bot), []);
  // Even with a `.git` file in the named folder, it has to point back at this repository's records.
  writeFileSync(path.join(record, "gitdir"), `${path.join(home, "sub", ".git")}\n`);
  mkdirSync(path.join(home, "sub"));
  writeFileSync(path.join(home, "sub", ".git"), `gitdir: ${path.join(root, "owner", ".git")}\n`);
  assert.deepEqual(await worktreesOf(bot), []);
  assert.ok(lstatSync(path.join(home, ".git")).isDirectory());
});

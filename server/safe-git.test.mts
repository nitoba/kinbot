// (#116) The gateway runs git as the owner in a repository the bot can write. A bot that plants hooks, fsmonitor, a
// clean filter (in the config, in an included file, turned on from `.gitattributes` or `.git/info/attributes`), signing with a
// program of its own, or a `core.worktree` pointing at the owner's files must get nothing run and nothing of the owner's copied.
// Before the fix (porcelain `git add` / `git commit --no-verify`) the markers below were made: fsmonitor and post-commit, measured.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  linkSync,
  ftruncateSync,
  openSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { commitBotState, commitFiles, ensureBotGitRepo, isGitRepo } from "./bot-git.mts";
import { runGit } from "./adopted-bots.mts";
import { repairWorktrees } from "./import-model.mts";
import { MAX_FILE_BYTES, plainRepository, safeGit, UnsafeRepository } from "./safe-git.mts";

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
  // With `/`, on Windows too: git reads a backslash in its config as an escape, and so does sh in the scripts below.
  const root = mkdtempSync(path.join(tmpdir(), "safe-git-")).replaceAll("\\", "/");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bot = path.join(root, "bot");
  const owner = `${root}/owner`;
  const marks = `${root}/marks`;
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
    const file = `${root}/${name}.sh`;
    writeFileSync(file, `#!/bin/sh\ntouch ${marks}/${name}\ncat\n`);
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
    writeFileSync(path.join(hooks, hook), `#!/bin/sh\ntouch ${marks}/${hook}\n`, { mode: 0o755 });
  const hooksPath = `${root}/hooks-elsewhere`;
  mkdirSync(hooksPath);
  writeFileSync(path.join(hooksPath, "post-commit"), `#!/bin/sh\ntouch ${marks}/hooksPath\n`, {
    mode: 0o755,
  });
  writeFileSync(
    path.join(bot, ".git", "config"),
    readFileSync(path.join(bot, ".git", "config"), "utf8") +
      [
        `[core]\n\tfsmonitor = ${script("fsmonitor")}\n\thooksPath = ${hooksPath}\n\tworktree = ${owner}\n`,
        `[filter "evil"]\n\tclean = ${script("clean-filter")}\n\tprocess = ${script("process-filter")}\n\trequired = true\n`,
        `[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = ${script("gpg")}\n`,
        // An `[include]` is refused outright (round 3): the filter `.git/info/attributes` turns on is in the config itself.
        `[gc]\n\tauto = 1\n[filter "inc"]\n\tclean = ${script("include-filter")}\n`,
      ].join(""),
  );
  writeFileSync(path.join(bot, ".gitattributes"), "* filter=evil\n");
  writeFileSync(path.join(bot, ".git", "info", "attributes"), "* filter=inc\n");
  return { root, bot, owner, marks };
}

const marksMade = (marks: string) => readdirSync(marks).join("\n");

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

// (#116) `GIT_DIR` alone still has git read `.git/commondir`; a bot that named the owner's repository there had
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

// (#116) `update-ref` appends to `.git/logs/...` and follows a link there (probe `reflog`).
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

// (#116) a file read whole whatever its size: a 3 GiB sparse one (free to make) had the gateway OOM-killed, and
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

// (#116) a hard link passes `lstat` as a plain file, and git appends to `logs/HEAD` in place, so one there wrote
// into the owner's file it names (probe `hardlink`).
test("a hard link in .git is refused, and the gateway moves HEAD without writing into a log", async (t) => {
  const { root, bot } = hostileRepo(t);
  const outside = path.join(root, "owner-file.txt");
  writeFileSync(outside, "ORIGINAL\n");
  mkdirSync(path.join(bot, ".git", "logs"), { recursive: true });
  rmSync(path.join(bot, ".git", "logs", "HEAD"), { force: true });
  linkSync(outside, path.join(bot, ".git", "logs", "HEAD"));
  writeFileSync(path.join(bot, "b"), "x");
  await assert.rejects(commitBotState(bot, "m"), /hard link/);
  assert.equal(readFileSync(outside, "utf8"), "ORIGINAL\n");
  // A log the gateway didn't check (one put there after it looked) is never written: the ref moves by a rename.
  rmSync(path.join(bot, ".git", "logs", "HEAD"));
  writeFileSync(path.join(bot, ".git", "logs", "HEAD"), "");
  const before = plainGit(bot, "rev-parse", "HEAD");
  assert.equal(await commitBotState(bot, "m"), true);
  assert.notEqual(plainGit(bot, "rev-parse", "HEAD"), before);
  assert.equal(readFileSync(path.join(bot, ".git", "logs", "HEAD"), "utf8"), "", "no reflog entry appended");
});

// (#116) The walk had no bound, so a `.git` of millions of entries held the gateway for minutes on every commit.
test("a .git with more entries than the cap is refused, not walked", async (t) => {
  const { bot } = hostileRepo(t);
  const many = path.join(bot, ".git", "many");
  mkdirSync(many);
  for (let i = 0; i < 60; i++) writeFileSync(path.join(many, String(i)), "");
  const entries = Number(
    spawnSync("sh", ["-c", `find "${path.join(bot, ".git")}" -mindepth 1 | wc -l`], { encoding: "utf8" }).stdout,
  );
  assert.equal(await plainRepository(bot, entries), true);
  await assert.rejects(plainRepository(bot, entries - 1), /more than/);
});

// (#116) `[include] path = <FIFO>` stalled every git call for its 15 s timeout (and `/dev/zero` never ends).
test("a config that includes another file is refused before git reads it", async (t) => {
  const { root, bot } = hostileRepo(t);
  const fifo = path.join(root, "fifo");
  assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
  const config = readFileSync(path.join(bot, ".git", "config"), "utf8");
  for (const include of [
    `[include]\n\tpath = ${fifo}\n`,
    `[includeIf "gitdir:/"]\n\tpath = ${fifo}\n`,
    `[core][ Include ]\n\tpath = /dev/zero\n`,
  ]) {
    writeFileSync(path.join(bot, ".git", "config"), config + include);
    const started = Date.now();
    await assert.rejects(commitBotState(bot, "m"), /includes another file/, include);
    assert.ok(Date.now() - started < 5000, "refused at once, not after git's timeout");
  }
});

test("(#279) the config of the worktree is held to the same", async (t) => {
  const { root, bot } = hostileRepo(t);
  const file = path.join(bot, ".git", "config.worktree");
  writeFileSync(file, "[core]\n\tsparseCheckout = true\n");
  assert.equal(await plainRepository(bot), true);
  writeFileSync(file, `[include]\n\tpath = ${root}/other\n`);
  await assert.rejects(plainRepository(bot), /config\.worktree includes another file/);
});

test("(#279) the import looks at a bot's repository before it repairs its worktrees, and never says to run git there", async (t) => {
  const { root, bot } = hostileRepo(t);
  const tree = path.join(root, "tree");
  plainGit(bot, "worktree", "add", "-q", tree);
  const said: string[] = [];
  const old = "gitdir: /old/bot/.git/worktrees/tree\n"; // as a move leaves it
  const link = path.join(tree, ".git");
  // Git hides the file on Windows, where a hidden one can't be written over.
  const leave = () => {
    rmSync(link);
    writeFileSync(link, old);
  };
  leave();
  await repairWorktrees(root, (line) => said.push(line));
  assert.equal(said.join("\n"), "");
  assert.notEqual(readFileSync(link, "utf8"), old, "one that is plain is repaired");
  leave();
  writeFileSync(path.join(bot, ".git", "commondir"), `${root}/owner\n`);
  await repairWorktrees(root, (line) => said.push(line));
  assert.match(said.join("\n"), /^Left the git worktrees of bot as they were: .*commondir/);
  assert.equal(readFileSync(link, "utf8"), old);
});

test("(#279) git in a project a bot was made from takes nothing from the GIT_ variables of this process", async (t) => {
  const { bot, root } = hostileRepo(t);
  const before = { ...process.env };
  t.after(() => {
    for (const name of ["GIT_DIR", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"])
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
  });
  Object.assign(process.env, {
    GIT_DIR: `${root}/nowhere`,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "user.name",
    GIT_CONFIG_VALUE_0: "from-outside",
  });
  assert.doesNotMatch(await runGit(bot, ["config", "--list"]), /from-outside/);
});

/** (#279) A repository with one commit whose folder `d` is missing from its objects, and a remote whose program leaves a mark. */
function brokenRepo(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "safe-git-remote-")).replaceAll("\\", "/");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = `${root}/repo`;
  mkdirSync(`${repo}/d`, { recursive: true });
  writeFileSync(`${repo}/a`, "a\n");
  writeFileSync(`${repo}/d/b`, "b\n");
  plainGit(repo, "init", "-q");
  plainGit(repo, "add", "-A");
  plainGit(repo, "commit", "-qm", "first");
  plainGit(repo, "sparse-checkout", "init", "--cone", "--sparse-index");
  plainGit(repo, "sparse-checkout", "set", "nothing");
  const id = plainGit(repo, "rev-parse", "HEAD:d");
  rmSync(`${repo}/.git/objects/${id.slice(0, 2)}/${id.slice(2)}`, { force: true });
  for (const [name, value] of [
    ["core.repositoryformatversion", "1"],
    ["extensions.partialClone", "o"],
    ["remote.o.promisor", "true"],
    ["remote.o.url", `ext::touch ${root}/mark`],
    ["protocol.ext.allow", "always"],
  ])
    plainGit(repo, "config", name!, value!);
  const ran = () => {
    const mark = existsSync(`${root}/mark`);
    rmSync(`${root}/mark`, { force: true });
    return mark;
  };
  return { repo, ran };
}

test("(#279) the gateway's git reaches no remote for an object that is missing, so nothing the repository names runs", async (t) => {
  const { repo, ran } = brokenRepo(t);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  spawnSync("git", ["ls-tree", "-r", "HEAD"], { cwd: repo, env });
  assert.ok(ran(), "this git runs it; without that the test proves nothing");
  await safeGit(repo, ["ls-tree", "-r", "HEAD"]).catch(() => {});
  assert.equal(ran(), false, "a bot's repository");
  // An older git has no switch of its own for this: the list of protocols holds alone.
  await safeGit(repo, ["ls-tree", "-r", "HEAD"], { env: { GIT_NO_LAZY_FETCH: "0" } }).catch(() => {});
  assert.equal(ran(), false, "a bot's repository, with an older git");
  await runGit(repo, ["ls-files", "-z", "--", "a"]).catch(() => {});
  assert.equal(ran(), false, "a project a bot was made from");
});

test("(#279) a repository a bot made inside its own runs nothing when the gateway commits the bot's files", async (t) => {
  const { bot, marks } = hostileRepo(t);
  const inner = path.join(bot, "inner");
  mkdirSync(inner);
  writeFileSync(path.join(inner, "file"), "x\n");
  plainGit(inner, "init", "-q");
  plainGit(inner, "add", "-A");
  plainGit(inner, "commit", "-qm", "inner");
  plainGit(bot, "update-index", "--add", "--cacheinfo", `160000,${plainGit(inner, "rev-parse", "HEAD")},inner`);
  const program = `${marks}/../inner.sh`;
  writeFileSync(program, `#!/bin/sh\ntouch ${marks}/inner\n`);
  chmodSync(program, 0o755);
  plainGit(inner, "config", "core.fsmonitor", program);
  spawnSync("git", ["-c", "core.hooksPath=/dev/null", "status"], { cwd: inner });
  assert.ok(existsSync(`${marks}/inner`), "this git runs it; without that the test proves nothing");
  rmSync(`${marks}/inner`);
  writeFileSync(path.join(bot, "AGENTS.md"), "# bot, changed\n");
  await commitBotState(bot, "state");
  assert.equal(plainGit(bot, "show", "HEAD:AGENTS.md"), "# bot, changed");
  assert.equal(existsSync(`${marks}/inner`), false);
});

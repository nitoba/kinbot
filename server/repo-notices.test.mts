// (#279) What Health says of the repositories in the bots' folders, with real git and real files in a temp folder.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { isCheckId } from "../shared/health.mts";
import { createRepoNotices, findRepos, isRepoCheck, repoFindings, settingRuns } from "./repo-notices.mts";

const onLinux = { skip: process.platform !== "linux" };
const git = (cwd: string, ...args: string[]) => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8", env });
  assert.equal(run.status, 0, run.stderr);
};

/** A hook git would start. */
const hook = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  chmodSync(file, 0o755);
};

function setup(t: TestContext, { own = true } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "repo-notices-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bot = path.join(root, "alpha");
  const make = (rel: string) => {
    const dir = path.join(bot, rel);
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "commit", "-q", "--allow-empty", "-m", "first");
    return dir;
  };
  make(".");
  const options = {
    file: path.join(root, "accepted.json"),
    folders: async () => [{ slug: "alpha", name: "Vega", dir: bot, own }],
  };
  return { root, bot, make, options, notices: () => createRepoNotices(options) };
}

test(
  "a repository with only git's own settings and samples says nothing, and neither does one in repos/",
  onLinux,
  async (t) => {
    const l = setup(t);
    const clone = l.make("repos/tool");
    git(clone, "remote", "add", "origin", "https://example.invalid/tool.git");
    git(clone, "config", "core.fsmonitor", "true");
    git(clone, "config", "alias.st", "status");
    assert.deepEqual(await l.notices().checks(), []);
  },
);

test(
  "each setting and hook that runs something is said with its file, in either place, until it is accepted as it is",
  onLinux,
  async (t) => {
    const l = setup(t);
    const clone = l.make("repos/tool");
    git(clone, "config", "core.fsmonitor", "/tmp/watch.sh");
    git(clone, "config", "filter.lfs.clean", "git-lfs clean -- %f");
    hook(path.join(clone, ".git/hooks/pre-commit"), "#!/bin/sh\necho hi\n");
    hook(path.join(l.bot, ".git/hooks/post-checkout"), "#!/bin/sh\n");
    writeFileSync(path.join(clone, ".git/hooks/pre-push"), "not executable, so git leaves it\n");
    const rows = await l.notices().checks();
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.ok(isCheckId(row.id) && isRepoCheck(row.id), row.id);
      assert.deepEqual([row.state, row.needsYou, row.action?.id, row.also?.id], ["warn", true, "guide", "accept-repo"]);
      assert.match(row.title, /Vega/);
    }
    const row = rows.find(({ message }) => message.includes("repos/tool"))!;
    assert.match(row.message, /^2 files in /);
    const steps = row.guide!.join("\n");
    assert.ok(steps.includes(`${clone}/.git/config: core.fsmonitor = /tmp/watch.sh`), steps);
    assert.ok(steps.includes(`${clone}/.git/config: filter.lfs.clean = git-lfs clean -- %f`), steps);
    assert.ok(steps.includes(`${clone}/.git/hooks/pre-commit: a hook`), steps);
    assert.doesNotMatch(steps, /pre-push/);

    assert.equal(await l.notices().accept(row.also!.param), true);
    assert.equal((await l.notices().checks()).length, 1, "the other repository is still said");
    // An ordinary change of the same file asks nothing; one of what runs does, and only of that file.
    git(clone, "config", "user.name", "someone");
    assert.equal((await l.notices().checks()).length, 1);
    hook(path.join(clone, ".git/hooks/pre-commit"), "#!/bin/sh\necho changed\n");
    const again = (await l.notices().checks()).find(({ message }) => message.includes("repos/tool"))!;
    assert.match(again.message, /^A file in /);
    assert.match(again.guide![0]!, /pre-commit/);
    git(clone, "config", "core.fsmonitor", "/tmp/other.sh");
    assert.match((await l.notices().checks()).find(({ id }) => id === again.id)!.message, /^2 files/);
  },
);

test("what changed since the owner looked is never accepted, nor anything they weren't shown", onLinux, async (t) => {
  const l = setup(t);
  const file = path.join(l.bot, ".git/hooks/pre-commit");
  hook(file, "#!/bin/sh\necho one\n");
  const [row] = await l.notices().checks();
  hook(file, "#!/bin/sh\necho two\n");
  for (const param of [row!.also!.param, `${row!.id}/`, row!.id, undefined, {}])
    assert.equal(await l.notices().accept(param), false);
  assert.equal(existsSync(l.options.file), false);
  writeFileSync(l.options.file, "{broken");
  assert.equal((await l.notices().checks()).length, 1, "an unreadable list accepts nothing");
});

test("hooks kept in the repository (husky) are said by their own files", onLinux, async (t) => {
  const l = setup(t, { own: false });
  git(l.bot, "config", "core.hooksPath", ".husky/_");
  hook(path.join(l.bot, ".husky/_/pre-commit"), "#!/bin/sh\nlint\n");
  const [row] = await l.notices().checks();
  assert.match(row!.message, /husky and Git LFS/);
  assert.match(row!.guide!.join("\n"), /\.husky\/_\/pre-commit: a hook/);
  await l.notices().accept(row!.also!.param);
  assert.deepEqual(await l.notices().checks(), []);
  hook(path.join(l.bot, ".husky/_/pre-commit"), "#!/bin/sh\nother\n");
  assert.equal((await l.notices().checks()).length, 1);
});

test(
  "clones already in the main folder are listed once, with what to do, and stay; a project's own aren't",
  onLinux,
  async (t) => {
    const l = setup(t);
    const old = l.make("work/old");
    l.make("repos/new");
    const rows = await l.notices().checks();
    assert.deepEqual(
      [rows.length, rows[0]!.id, rows[0]!.state, rows[0]!.needsYou],
      [1, "repos-elsewhere", "optional", undefined],
    );
    assert.equal(rows[0]!.guide![0], old);
    assert.match(rows[0]!.guide![1]!, /move each one to repos\//);
    assert.ok(existsSync(path.join(old, ".git", "HEAD")));
    const project = createRepoNotices({
      ...l.options,
      folders: async () => [{ slug: "a", name: "A", dir: l.bot, own: false }],
    });
    assert.deepEqual(await project.checks(), []);
  },
);

test(
  "a .git that leads out, shared settings from another folder, a bare repository and a submodule's are looked at",
  onLinux,
  async (t) => {
    const l = setup(t);
    mkdirSync(path.join(l.bot, "a"));
    writeFileSync(path.join(l.bot, "a/.git"), `gitdir: ${l.root}/elsewhere\n`);
    mkdirSync(path.join(l.bot, "b"));
    symlinkSync(l.root, path.join(l.bot, "b/.git"));
    writeFileSync(path.join(l.make("repos/c"), ".git/commondir"), `${l.root}\n`);
    git(l.bot, "clone", "-q", "--bare", ".", "repos/d.git");
    git(path.join(l.bot, "repos/d.git"), "config", "core.sshCommand", "/tmp/ssh.sh");
    const module = path.join(l.bot, ".git/modules/group/mod");
    mkdirSync(module, { recursive: true });
    git(module, "init", "-q", "--bare");
    git(module, "config", "diff.external", "/tmp/diff.sh");
    writeFileSync(path.join(l.make("repos/e"), ".git/config"), "[core\nbroken");
    const said = (await l.notices().checks()).flatMap(({ guide }) => guide ?? []).join("\n");
    for (const words of [
      /alpha\/a\/\.git: leads to .*elsewhere/,
      /alpha\/b\/\.git: leads to /,
      /repos\/c\/\.git\/commondir: leads to /,
      /repos\/d\.git\/config: core\.sshcommand = \/tmp\/ssh\.sh/,
      /modules\/group\/mod\/config: diff\.external/,
      /repos\/e\/\.git\/config: can't be read/,
    ])
      assert.match(said, words);
  },
);

test(
  "a worktree of the bot's repository says nothing of its own, and its repository's files are said once",
  onLinux,
  async (t) => {
    const l = setup(t);
    git(l.bot, "worktree", "add", "-q", "repos/tree");
    assert.deepEqual(await l.notices().checks(), []);
    hook(path.join(l.bot, ".git/hooks/pre-commit"), "#!/bin/sh\n");
    assert.equal((await l.notices().checks()).length, 1);
  },
);

test("looking runs nothing, reads nothing else a config names, and a folder too big is said", onLinux, async (t) => {
  const l = setup(t);
  const mark = path.join(l.root, "ran");
  git(l.bot, "config", "core.fsmonitor", `touch ${mark}`);
  git(l.bot, "config", "core.pager", `touch ${mark}`);
  appendFileSync(path.join(l.bot, ".git/config"), "[include]\n\tpath = /dev/zero\n");
  const [repo] = (await findRepos(l.bot)).repos;
  assert.match((await repoFindings(l.bot, repo!))[0]!.says.join("\n"), /include\.path = \/dev\/zero/);
  assert.equal(existsSync(mark), false);
  for (let n = 0; n < 30; n++) mkdirSync(path.join(l.bot, `d${n}/e`), { recursive: true });
  assert.equal((await findRepos(l.bot, 20)).partial, true);
  assert.equal((await findRepos(l.bot)).partial, false);
});

test("settingRuns knows the settings that start a program, whatever the name in the middle", () => {
  for (const [name, value] of [
    ["core.sshcommand", "x"],
    ["filter.a b.process", "x"],
    ["credential.https://a.b.helper", "!x"],
    ["alias.go", "!x"],
    ["remote.o.url", "ext::x"],
    ["url.ext::x.insteadof", "https:"],
    ["includeif.gitdir:/a.path", "x"],
    ["submodule.s.update", "!x"],
    ["hook.a.command", "x"],
  ])
    assert.equal(settingRuns(name!, value!), true, name);
  for (const [name, value] of [
    ["core.fsmonitor", "false"],
    ["core.hookspath", "/dev/null"],
    ["credential.helper", ""],
    ["alias.go", "log"],
    ["remote.o.url", "git@host:a/b"],
    ["submodule.s.update", "merge"],
    ["user.name", "x"],
  ])
    assert.equal(settingRuns(name!, value!), false, name);
});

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
  statSync,
  symlinkSync,
  utimesSync,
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
  const one = createRepoNotices(options);
  return { root, bot, make, options, notices: () => one };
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

const runs = (rows: { id: string }[]) => rows.filter(({ id }) => id.startsWith("repo-runs")).length;
const texts = async (l: ReturnType<typeof setup>) =>
  (await l.notices().checks()).flatMap(({ guide }) => guide ?? []).join("\n");

test("a worktree's own way to its repository is checked, and what git reads when it is gone", onLinux, async (t) => {
  const l = setup(t);
  git(l.bot, "worktree", "add", "-q", path.join(l.root, "outside"));
  const common = path.join(l.bot, ".git/worktrees/outside/commondir");
  assert.deepEqual(await l.notices().checks(), []);
  writeFileSync(common, `${l.root}\n`);
  assert.match(await texts(l), /worktrees\/outside\/commondir: leads to .*, outside this folder/);
  const other = l.make("repos/other");
  writeFileSync(common, `${other}/.git\n`);
  const within = await texts(l);
  assert.match(
    within,
    /worktrees\/outside\/commondir: leads to .*repos\/other\/\.git$/m,
    "it isn't outside, and isn't said to be",
  );
  rmSync(common);
  writeFileSync(path.join(path.dirname(common), "config"), "[core]\n\tfsmonitor = /tmp/x.sh\n");
  assert.match(await texts(l), /worktrees\/outside\/config: core\.fsmonitor/);
});

test("the settings that looked like nothing are said, and the old files of remotes", onLinux, async (t) => {
  for (const [name, value] of [
    ["include.path", "1"],
    ["includeif.gitdir:/.path", "no"],
    ["core.sshcommand", "on"],
    ["protocol.ext.allow", "always"],
    ["protocol.allow", "user"],
    ["gc.recentobjectshook", "x"],
    ["lfs.customtransfer.a.path", "x"],
  ])
    assert.equal(settingRuns(name!, value!), true, name);
  for (const [name, value] of [
    ["protocol.file.allow", "always"],
    ["protocol.ext.allow", "never"],
    ["pager.log", "false"],
  ])
    assert.equal(settingRuns(name!, value!), false, name);
  const l = setup(t);
  mkdirSync(path.join(l.bot, ".git/remotes"));
  writeFileSync(path.join(l.bot, ".git/remotes/a"), "URL: https://example.invalid/a\n");
  git(l.bot, "config", "core.worktree", "..");
  assert.deepEqual(await l.notices().checks(), []);
  writeFileSync(path.join(l.bot, ".git/remotes/b"), "URL: ext::x\n");
  git(l.bot, "config", "core.worktree", l.root);
  const said = await texts(l);
  assert.match(said, /\.git\/remotes\/b: URL: ext::x/);
  assert.match(said, /config: core\.worktree = /);
});

const notRoot = { skip: process.platform !== "linux" || process.getuid?.() === 0 };
test("a folder that can't be read is named, wherever it is, and one that isn't there isn't", notRoot, async (t) => {
  const l = setup(t);
  const hidden = path.join(l.bot, "a/b/c");
  mkdirSync(path.join(hidden, "d"), { recursive: true });
  chmodSync(hidden, 0o300);
  const hooks = path.join(l.bot, ".git/hooks");
  chmodSync(hooks, 0o300);
  const rows = await l
    .notices()
    .checks()
    .finally(() => [hidden, hooks].forEach((dir) => chmodSync(dir, 0o700)));
  const missed = rows.find(({ id }) => id === "repos-partial");
  assert.deepEqual([missed?.state, missed?.guide?.[0]], ["warn", `${hidden}: this folder can't be read`]);
  assert.match(rows.find(({ id }) => id.startsWith("repo-runs"))!.guide!.join("\n"), /\.git\/hooks: can't be read/);
});

test(
  "many repositories never silence the notices: what there wasn't time for is named, and the rest is said",
  onLinux,
  async (t) => {
    const l = setup(t);
    for (const name of ["a", "b"]) l.make(`repos/${name}`);
    hook(path.join(l.bot, ".git/hooks/pre-commit"), "#!/bin/sh\n");
    hook(path.join(l.bot, "repos/a/.git/hooks/pre-commit"), "#!/bin/sh\n");
    let slow = false;
    const waiting: (() => void)[] = [];
    const notices = createRepoNotices({
      ...l.options,
      budgetMs: 300,
      findings: async (root, repo) => {
        if (slow && repo.at !== ".") await new Promise<void>((resolve) => void waiting.push(resolve));
        return repoFindings(root, repo);
      },
    });
    assert.equal(runs(await notices.checks()), 2);
    slow = true;
    const rows = await notices.checks();
    assert.equal(runs(rows), 2, "one found now, one kept from before");
    assert.match(rows.at(-1)!.guide!.join("\n"), /repos\/a: there wasn't time yet/);
    for (const go of waiting) go();
  },
);

test("git is asked only about a config that is new", onLinux, async (t) => {
  const l = setup(t);
  for (let n = 0; n < 40; n++) {
    const dir = l.make(`repos/r${n}`);
    git(dir, "config", "user.name", `n${n}-${l.root}`);
  }
  assert.deepEqual(await l.notices().checks(), []);
  const before = process.env.PATH;
  t.after(() => void (process.env.PATH = before));
  process.env.PATH = "/nonexistent"; // no git to ask
  assert.deepEqual(await l.notices().checks(), []);
});

test("an acceptance ends when a file it leads to changes: an included one, a link's target", onLinux, async (t) => {
  const l = setup(t);
  const acceptAll = async () => {
    for (const { also } of await l.notices().checks()) assert.equal(await l.notices().accept(also!.param), true);
    assert.deepEqual(await l.notices().checks(), []);
  };
  const included = path.join(l.bot, "more.conf");
  writeFileSync(included, "[user]\n\tname = a\n");
  git(l.bot, "config", "include.path", "../more.conf");
  const target = path.join(l.bot, "script.sh");
  hook(target, "#!/bin/sh\necho one\n");
  symlinkSync("../../script.sh", path.join(l.bot, ".git/hooks/pre-commit"));
  await acceptAll();
  writeFileSync(included, "[core]\n\tfsmonitor = /tmp/x.sh\n");
  assert.match(await texts(l), /more\.conf: core\.fsmonitor/);
  await acceptAll();
  const { atime, mtime, size } = statSync(target);
  writeFileSync(target, "#!/bin/sh\necho two\n");
  utimesSync(target, atime, mtime);
  assert.equal(statSync(target).size, size);
  assert.match(await texts(l), /pre-commit: a hook/);
});

test("a long list is cut and says how much more there is, and only what was shown is accepted", onLinux, async (t) => {
  const l = setup(t);
  for (let n = 10; n < 25; n++) hook(path.join(l.bot, `.git/hooks/h${n}`), `#!/bin/sh\n# ${n}\n`);
  for (let n = 0; n < 20; n++) git(l.bot, "config", `alias.a${n}`, "!x");
  const [row] = await l.notices().checks();
  assert.match(row!.message, /^16 files/);
  assert.match(row!.guide!.join("\n"), /config: and 12 more/);
  assert.match(row!.guide!.join("\n"), /And 4 more files/);
  assert.equal(await l.notices().accept(row!.also!.param), true);
  const [rest] = await l.notices().checks();
  assert.match(rest!.message, /^4 files/);
  writeFileSync(path.join(l.bot, ".git/hooks/big"), Buffer.alloc((4 << 20) + 1), { mode: 0o755 });
  const [big] = await l.notices().checks();
  assert.match(big!.guide!.join("\n"), /big: too big to look at/);
  assert.equal(await l.notices().accept(big!.also!.param), true);
  assert.match((await l.notices().checks())[0]!.guide!.join("\n"), /big: too big/, "one nobody looked at stays");
});

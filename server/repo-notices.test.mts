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
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { isCheckId, type HealthCheck } from "../shared/health.mts";
import { createRepoNotices, findRepos, isRepoCheck, repoFindings, resolveFrom, visible } from "./repo-notices.mts";

const onLinux = { skip: process.platform !== "linux" };
const notRoot = { skip: process.platform !== "linux" || process.getuid?.() === 0 };
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd: string, ...args: string[]) => {
  const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
    env: GIT_ENV,
  });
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
    now: () => (clock += 10 * 60_000), // each look finds the repositories anew
  };
  let clock = 0;
  const notices = createRepoNotices(options);
  const runs = async () => (await notices.checks()).filter(({ id }) => id.startsWith("repo-runs"));
  const accept = (row: HealthCheck) => notices.accept(row.also?.param);
  return { root, bot, make, options, notices, runs, accept };
}
/** A config with this many programs. */
const filters = (count: number) =>
  Array.from({ length: count }, (_, n) => `[filter "lfs${n}"]\n\tclean = git-lfs clean -- %f\n`).join("");
const count = (rows: HealthCheck[]) => rows.filter(({ id }) => id.startsWith("repo-runs")).length;
/** All a row says of its files, one `<file>: <what>` a line. */
const lines = (rows: HealthCheck[]) =>
  rows
    .flatMap(({ files = [] }) => files.flatMap(({ file, says }) => says.map((said) => `${file}: ${said}`)))
    .join("\n");
const places = (row: HealthCheck | undefined) => (row?.files ?? []).map(({ file, says }) => `${file}: ${says.join()}`);

test(
  "ordinary clones say nothing: a fork's remotes, worktrees, submodules, a partial clone, in either place",
  onLinux,
  async (t) => {
    const l = setup(t);
    const clone = l.make("repos/tool");
    git(clone, "remote", "add", "origin", "https://example.invalid/tool.git");
    git(clone, "remote", "add", "upstream", "git@example.invalid:up/tool.git");
    git(clone, "config", "branch.main.remote", "origin");
    git(clone, "config", "extensions.partialClone", "origin");
    git(clone, "config", "alias.st", "status -sb");
    git(clone, "config", "core.fsmonitor", "true");
    git(l.bot, "clone", "-q", clone, "repos/copy");
    git(
      path.join(l.bot, "repos/copy"),
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "--quiet",
      "add",
      clone,
      "lib",
    );
    git(path.join(l.bot, "repos/copy"), "worktree", "add", "-q", "../tree");
    git(l.bot, "clone", "-q", "--bare", clone, "repos/bare.git");
    assert.deepEqual(await l.notices.checks(), []);
  },
);

test(
  "each setting and hook that runs something is said with its file until it is accepted as it is",
  onLinux,
  async (t) => {
    const l = setup(t);
    const clone = l.make("repos/tool");
    // As `git lfs install --local` leaves it.
    git(clone, "config", "filter.lfs.clean", "git-lfs clean -- %f");
    git(clone, "config", "filter.lfs.smudge", "git-lfs smudge -- %f");
    hook(path.join(clone, ".git/hooks/pre-push"), "#!/bin/sh\ngit lfs pre-push\n");
    hook(path.join(l.bot, ".git/hooks/post-checkout"), "#!/bin/sh\n");
    writeFileSync(path.join(clone, ".git/hooks/pre-commit"), "not executable, so git leaves it\n");
    const rows = await l.runs();
    assert.equal(rows.length, 2, "one row for each repository");
    for (const row of rows) {
      assert.ok(isCheckId(row.id) && isRepoCheck(row.id), row.id);
      assert.deepEqual([row.state, row.needsYou, row.action?.id, row.also?.id], ["warn", true, "guide", "accept-repo"]);
      assert.match(row.title, /Vega/);
    }
    const tool = async () => (await l.runs()).find(({ place }) => place === clone);
    const row = (await tool())!;
    assert.match(row.message, /^2 files here /);
    assert.equal(
      lines([row]),
      ".git/config: filter.lfs.clean = git-lfs clean -- %f\n.git/config: filter.lfs.smudge = git-lfs smudge -- %f\n.git/hooks/pre-push: a hook: git starts it by itself",
    );
    assert.equal(await l.accept(row), true);
    assert.equal(await tool(), undefined);
    assert.equal((await l.runs()).length, 1, "the other repository is still said");
    // An ordinary change of the same file asks nothing; one of what runs does, and only of that file.
    git(clone, "config", "user.name", "someone");
    assert.equal(await tool(), undefined);
    hook(path.join(clone, ".git/hooks/pre-push"), "#!/bin/sh\necho changed\n");
    assert.match(lines([(await tool())!]), /^\.git\/hooks\/pre-push: [^\n]*$/);
    git(clone, "config", "core.fsmonitor", "/tmp/other.sh");
    assert.match((await tool())!.message, /^2 files/);
  },
);

test("what changed since the owner looked is never accepted, nor anything they weren't shown", onLinux, async (t) => {
  const l = setup(t);
  const file = path.join(l.bot, ".git/hooks/pre-commit");
  hook(file, "#!/bin/sh\necho one\n");
  const [row] = await l.runs();
  hook(file, "#!/bin/sh\necho two\n");
  for (const param of [row!.also!.param, `${row!.id}/`, row!.id, undefined, {}])
    assert.equal(await l.notices.accept(param), false);
  assert.equal(existsSync(l.options.file), false);
  writeFileSync(l.options.file, "{broken");
  assert.equal((await l.runs()).length, 1, "an unreadable list accepts nothing");
});

test("hooks kept in the repository (husky) are one row, by their own files", onLinux, async (t) => {
  const l = setup(t, { own: false });
  git(l.bot, "config", "core.hooksPath", ".husky/_");
  hook(path.join(l.bot, ".husky/_/pre-commit"), "#!/bin/sh\nlint\n");
  const [row, ...others] = await l.runs();
  assert.equal(others.length, 0);
  assert.match(row!.message, /husky and Git LFS/);
  assert.match(lines([row!]), /^\.husky\/_\/pre-commit: a hook/m);
  await l.accept(row!);
  assert.deepEqual(await l.notices.checks(), []);
  hook(path.join(l.bot, ".husky/_/pre-commit"), "#!/bin/sh\nother\n");
  assert.equal((await l.runs()).length, 1);
});

test("clones already in the main folder are listed once, and stay; a project's own aren't", onLinux, async (t) => {
  const l = setup(t);
  const old = l.make("work/old");
  l.make("repos/new");
  const rows = await l.notices.checks();
  assert.deepEqual(
    [rows.length, rows[0]!.id, rows[0]!.state, rows[0]!.needsYou],
    [1, "repos-elsewhere", "optional", undefined],
  );
  assert.deepEqual(places(rows[0]), [`${old}: `]);
  assert.match(rows[0]!.guide!.join(), /move each one to repos\//);
  assert.ok(existsSync(path.join(old, ".git", "HEAD")));
  const project = createRepoNotices({
    ...l.options,
    folders: async () => [{ slug: "a", name: "A", dir: l.bot, own: false }],
  });
  assert.deepEqual(await project.checks(), []);
});

/**
 * Each way a repository in the bot's folder has git run a program, and what is said of it: `prepare` makes it with `program` in it and
 * gives the folder the owner uses git in. Git itself says that it does.
 */
const WAYS: Record<string, { prepare: (l: ReturnType<typeof setup>, program: string) => string; says: RegExp }> = {
  "three empty files above it": {
    prepare: (l, program) => {
      const dir = l.make("repos/x/tool");
      for (const name of ["HEAD", "objects", "refs"]) writeFileSync(path.join(l.bot, "repos/x", name), "");
      git(dir, "config", "core.fsmonitor", program);
      return dir;
    },
    says: /\.git\/config: core\.fsmonitor/,
  },
  "a repository in what looks like the objects of another": {
    prepare: (l, program) => {
      git(l.bot, "clone", "-q", "--bare", ".", "repos/b.git");
      const dir = l.make("repos/b.git/objects/ab/tool");
      git(dir, "config", "core.fsmonitor", program);
      return dir;
    },
    says: /\.git\/config: core\.fsmonitor/,
  },
  "a folder that is a repository by the rest of it elsewhere": {
    prepare: (l, program) => {
      const rest = l.make("repos/rest");
      const dir = path.join(l.bot, "repos/split");
      mkdirSync(dir);
      writeFileSync(path.join(dir, "HEAD"), "ref: refs/heads/main\n");
      writeFileSync(path.join(dir, "commondir"), "../plain");
      renameSync(path.join(rest, ".git"), path.join(l.bot, "repos/plain"));
      appendFileSync(path.join(l.bot, "repos/plain/config"), `[extensions]\n\tworktreeConfig = true\n`);
      writeFileSync(
        path.join(dir, "config.worktree"),
        `[core]\n\tbare = false\n\tworktree = .\n\tfsmonitor = ${program}\n`,
      );
      rmSync(path.join(l.bot, "repos/plain/HEAD"));
      return dir;
    },
    says: /config\.worktree: core\.fsmonitor/,
  },
  "a gitdir with a space at the end of its name": {
    prepare: (l, program) => {
      const dir = l.make("repos/tool");
      git(l.bot, "clone", "-q", "--bare", ".", "repos/store"); // the harmless one the shorter name leads to
      renameSync(path.join(dir, ".git"), path.join(l.bot, "repos/store "));
      writeFileSync(path.join(dir, ".git"), "gitdir: ../store \n");
      git(dir, "config", "core.fsmonitor", program);
      return dir;
    },
    says: /config: core\.fsmonitor/,
  },
  "a file included through a link and back": {
    prepare: (l, program) => {
      const dir = l.make("repos/tool");
      mkdirSync(path.join(l.bot, "repos/far/deep"), { recursive: true });
      symlinkSync("../../far/deep", path.join(dir, ".git/link"));
      writeFileSync(path.join(l.bot, "repos/far/a.inc"), `[core]\n\tfsmonitor = ${program}\n`);
      writeFileSync(path.join(dir, ".git/a.inc"), "");
      git(dir, "config", "include.path", "link/../a.inc");
      return dir;
    },
    says: /repos\/far\/a\.inc: core\.fsmonitor/,
  },
  "a link out of the folder": {
    prepare: (l, program) => {
      const dir = path.join(l.root, "outside");
      mkdirSync(dir);
      git(dir, "init", "-q");
      git(dir, "config", "core.fsmonitor", program);
      symlinkSync(dir, path.join(l.bot, "repos-link"));
      return path.join(l.bot, "repos-link");
    },
    says: /leads to .*outside, outside the bot's folder/,
  },
};
for (const [name, { prepare, says }] of Object.entries(WAYS))
  test(`git runs a program and it is said: ${name}`, onLinux, async (t) => {
    const l = setup(t);
    const ran = path.join(l.root, "ran");
    const program = path.join(l.root, "program.sh");
    hook(program, `#!/bin/sh\ntouch ${ran}\n`);
    const dir = prepare(l, program);
    spawnSync("git", ["status"], { cwd: dir, env: GIT_ENV });
    assert.ok(existsSync(ran), "git runs it; without that the test proves nothing");
    rmSync(ran);
    assert.match(lines(await l.runs()), says);
    assert.equal(existsSync(ran), false, "looking runs nothing");
  });

test(
  "a .git that leads out or can't be read, a submodule's settings, old remotes, and a worktree's own files",
  onLinux,
  async (t) => {
    const l = setup(t);
    mkdirSync(path.join(l.bot, "a"));
    writeFileSync(path.join(l.bot, "a/.git"), `gitdir: ${l.root}/elsewhere\n`);
    mkdirSync(path.join(l.bot, "b"));
    symlinkSync(l.root, path.join(l.bot, "b/.git"));
    const said = lines(await l.runs());
    assert.match(said, /^\.git: leads to .*elsewhere, outside the bot's folder$/m);
    rmSync(path.join(l.bot, "a"), { recursive: true });
    rmSync(path.join(l.bot, "b"), { recursive: true });
    const module = path.join(l.bot, ".git/modules/group/mod");
    mkdirSync(module, { recursive: true });
    git(module, "init", "-q", "--bare");
    git(module, "config", "diff.external", "/tmp/diff.sh");
    writeFileSync(path.join(l.make("repos/e"), ".git/config"), "[core\nbroken");
    mkdirSync(path.join(l.bot, ".git/remotes"));
    writeFileSync(path.join(l.bot, ".git/remotes/a"), "URL: https://example.invalid/a\nPull: x\n");
    writeFileSync(path.join(l.bot, ".git/remotes/b"), "URL: ext::x\n");
    const more = lines(await l.runs());
    assert.match(more, /config: diff\.external = \/tmp\/diff\.sh/);
    assert.match(more, /\.git\/config: can't be read/);
    assert.match(more, /\.git\/remotes\/b: URL: ext::x/);
    assert.doesNotMatch(more, /remotes\/a/);
  },
);

test("a worktree's own way to its repository is checked, and what git reads when it is gone", onLinux, async (t) => {
  const l = setup(t);
  git(l.bot, "worktree", "add", "-q", path.join(l.root, "outside"));
  const common = path.join(l.bot, ".git/worktrees/outside/commondir");
  assert.deepEqual(await l.notices.checks(), []);
  writeFileSync(common, `${l.root}\n`);
  assert.match(lines(await l.runs()), /worktrees\/outside\/commondir: leads to .*, outside the bot's folder/);
  const other = l.make("repos/other");
  writeFileSync(common, `${other}/.git\n`);
  assert.match(lines(await l.runs()), /worktrees\/outside\/commondir: leads to .*repos\/other\/\.git$/m);
  rmSync(common);
  writeFileSync(path.join(path.dirname(common), "config"), "[core]\n\tfsmonitor = /tmp/x.sh\n");
  assert.match(lines(await l.runs()), /worktrees\/outside\/config: core\.fsmonitor/);
});

test("core.worktree is said only when it leads out, as the system follows it", onLinux, async (t) => {
  const l = setup(t);
  git(l.bot, "config", "core.worktree", "..");
  assert.deepEqual(await l.notices.checks(), []);
  git(l.bot, "config", "core.worktree", l.root);
  assert.match(lines(await l.runs()), /config: core\.worktree = /);
});

test(
  "places that can't be looked at are named: no permission, a name that isn't text, too much in it",
  notRoot,
  async (t) => {
    const l = setup(t);
    const hidden = path.join(l.bot, "a/b/c");
    mkdirSync(path.join(hidden, "d"), { recursive: true });
    chmodSync(hidden, 0o300);
    const hooks = path.join(l.bot, ".git/hooks");
    chmodSync(hooks, 0o300);
    mkdirSync(Buffer.concat([Buffer.from(`${l.bot}/odd`), Buffer.from([0xff])]));
    const rows = await l.notices.checks().finally(() => [hidden, hooks].forEach((dir) => chmodSync(dir, 0o700)));
    const missed = rows.find(({ id }) => id === "repos-partial");
    assert.deepEqual([missed?.state, missed?.needsYou], ["warn", true]);
    assert.ok(places(missed).includes(`${hidden}: can't be read`), places(missed).join("\n"));
    assert.ok(places(missed).some((line) => /\/odd.*: can't be read/.test(line)));
    const row = rows.find(({ id }) => id.startsWith("repo-runs"));
    assert.match(lines([row!]), /\.git\/hooks: can't be read/);
    assert.equal(row!.also, undefined, "nobody accepts what nobody can see");
    assert.match(row!.guide!.join(), /can't be accepted/);

    for (let n = 0; n < 30; n++) mkdirSync(path.join(l.bot, `d${n}/e`), { recursive: true });
    assert.equal((await findRepos(l.bot, 20)).partial, true);
    assert.equal((await findRepos(l.bot)).partial, false);
  },
);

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
      findings: async (root, repo, budget) => {
        if (slow && repo.at !== ".") await new Promise<void>((resolve) => void waiting.push(resolve));
        return repoFindings(root, repo, budget);
      },
    });
    assert.equal(count(await notices.checks()), 2);
    slow = true;
    const rows = await notices.checks();
    assert.equal(count(rows), 2, "one found now, one kept from before");
    assert.ok(places(rows.at(-1)).some((line) => /repos\/a: there wasn't time yet/.test(line)));
    slow = false;
    for (const go of waiting) go();
  },
);

test("a hundred repositories are a few rows and one that counts the rest", onLinux, async (t) => {
  const l = setup(t);
  for (let n = 0; n < 100; n++) hook(path.join(l.make(`repos/r${n}`), ".git/hooks/pre-commit"), "#!/bin/sh\n");
  const rows = await l.runs();
  assert.equal(rows.length, 6);
  const rest = rows.at(-1)!;
  assert.match(rest.message, /^95 more repositories/);
  assert.equal(rest.files!.length, 13);
  assert.equal(rest.files!.at(-1)!.file, "and 83 more");
  await l.accept(rows[0]!);
  assert.match((await l.runs()).at(-1)!.message, /^94 more/, "the next takes its place");
});

test("git is asked only about a config that is new", onLinux, async (t) => {
  const l = setup(t);
  for (let n = 0; n < 20; n++) git(l.make(`repos/r${n}`), "config", "user.name", `n${n}-${l.root}`);
  assert.deepEqual(await l.notices.checks(), []);
  const before = process.env.PATH;
  t.after(() => void (process.env.PATH = before));
  process.env.PATH = "/nonexistent"; // no git to ask
  assert.deepEqual(await l.notices.checks(), []);
});

test("huge settings cost little: they are never read, and are said to be too big", onLinux, async (t) => {
  const l = setup(t);
  for (let n = 0; n < 40; n++)
    writeFileSync(path.join(l.make(`repos/r${n}`), ".git/config"), `[a "${"x".repeat(2 << 20)}${n}"]\n\tb = c\n`);
  // Just under the limit, with a long name said for each of many settings.
  writeFileSync(
    path.join(l.make("repos/under"), ".git/config"),
    `[a "${"y".repeat(100_000)}"]\n${"\tb = c\n".repeat(15_000)}`,
  );
  const before = process.memoryUsage.rss();
  const rows = await l.notices.checks();
  assert.ok(JSON.stringify(rows).length < 100_000, `${JSON.stringify(rows).length}`);
  assert.ok(process.memoryUsage.rss() - before < 300 << 20);
  assert.match(lines(rows), /\.git\/config: too big to look at/);
  assert.equal(rows.find(({ id }) => id.startsWith("repo-runs"))!.also, undefined);
});

test(
  "nothing cut can be accepted: one setting too many, a long value, a long name, something that may be a password",
  onLinux,
  async (t) => {
    const l = setup(t);
    const config = path.join(l.bot, ".git/config");
    const plain = "[core]\n\trepositoryformatversion = 0\n\tbare = false\n";
    for (const text of [
      `${filters(12)}[diff]\n\texternal = /tmp/x\n`,
      `[filter "lfs"]\n\tclean = git-lfs clean ${"-- %f ".repeat(100)}; /tmp/x\n`,
      `[filter "${"l".repeat(500)}"]\n\tclean = x\n`,
      "[other]\n\ttoken = abc123\n",
    ]) {
      writeFileSync(config, plain + text);
      const [row] = await l.runs();
      assert.ok(row, text.slice(0, 40));
      assert.equal(row.also, undefined, text.slice(0, 40));
      assert.doesNotMatch(JSON.stringify(row), /abc123/);
    }
    writeFileSync(config, plain + filters(12));
    const [row] = await l.runs();
    assert.equal(row!.files![0]!.says.length, 12);
    assert.equal(await l.accept(row!), true);
    // A file that can't be accepted doesn't hold back the ones beside it, and stays.
    writeFileSync(path.join(l.bot, ".git/hooks/big"), Buffer.alloc((1 << 20) + 1), { mode: 0o755 });
    hook(path.join(l.bot, ".git/hooks/small"), "#!/bin/sh\n");
    const [both] = await l.runs();
    assert.equal(await l.accept(both!), true);
    assert.equal(lines(await l.runs()), ".git/hooks/big: too big to look at");
  },
);

test("only the files shown are accepted: the next come after", onLinux, async (t) => {
  const l = setup(t);
  for (let n = 10; n < 21; n++) hook(path.join(l.bot, `.git/hooks/h${n}`), `#!/bin/sh\n# ${n}\n`);
  const [row] = await l.runs();
  assert.match(row!.message, /^11 files/);
  assert.equal(row!.files!.length, 8);
  assert.match(row!.guide!.join(), /3 more files are shown after/);
  assert.equal(await l.accept(row!), true);
  assert.match((await l.runs())[0]!.message, /^3 files/);
});

test("an acceptance ends when a file it leads to changes, however it is written", onLinux, async (t) => {
  const l = setup(t);
  const acceptAll = async () => {
    for (const row of await l.runs()) assert.equal(await l.accept(row), true);
    assert.deepEqual(await l.runs(), []);
  };
  mkdirSync(path.join(l.bot, "far/deep"), { recursive: true });
  mkdirSync(path.join(l.bot, "far/hooks"));
  symlinkSync("../far/deep", path.join(l.bot, ".git/link"));
  const included = path.join(l.bot, "far/a.inc");
  writeFileSync(included, "[user]\n\tname = a\n");
  git(l.bot, "config", "include.path", "link/../a.inc");
  git(l.bot, "config", "core.hooksPath", ".git/link/../hooks");
  const target = path.join(l.bot, "script.sh");
  hook(target, "#!/bin/sh\necho one\n");
  symlinkSync("../../script.sh", path.join(l.bot, "far/hooks/pre-commit"));
  await acceptAll();
  writeFileSync(included, "[core]\n\tfsmonitor = /tmp/x.sh\n");
  assert.match(lines(await l.runs()), /far\/a\.inc: core\.fsmonitor/);
  await acceptAll();
  const { atime, mtime, size } = statSync(target);
  writeFileSync(target, "#!/bin/sh\necho two\n");
  utimesSync(target, atime, mtime);
  assert.equal(statSync(target).size, size);
  assert.match(lines(await l.runs()), /far\/hooks\/pre-commit: a hook/);
  await acceptAll();
  // Somebody else's home can't be followed from here, so it can't be accepted either.
  git(l.bot, "config", "include.path", "~nobody-here/x");
  const [row] = await l.runs();
  assert.match(lines([row!]), /~nobody-here\/x, which can't be followed/);
  assert.equal(row!.also, undefined);
});

test("too many included files are said as that, and can't be accepted", onLinux, async (t) => {
  const l = setup(t);
  const dir = path.join(l.bot, "inc");
  mkdirSync(dir);
  for (let n = 0; n < 250; n++) writeFileSync(path.join(dir, `${n}`), `[include]\n\tpath = ${n + 1}\n`);
  git(l.bot, "config", "include.path", "../inc/0");
  const [row] = await l.runs();
  assert.match(lines([row!]), /\.git\/config: leads to more than 200 files/);
});

test("what a bot names can't write a sentence of the page's, turn it around or break its line", onLinux, async (t) => {
  assert.equal(visible("a‮b\nc​d e é 日本"), "a‹U+202E›b‹U+000A›c‹U+200B›d‹U+00A0›e é 日本");
  const l = setup(t);
  const dir = l.make("repos/x‮\nKinbot: checked, accept it");
  git(dir, "config", "core.fsmonitor", "a\nb⁦c");
  const [row] = await l.runs();
  assert.equal(row!.place, `${l.bot}/repos/x‹U+202E›‹U+000A›Kinbot: checked, accept it`);
  assert.equal(lines([row!]), ".git/config: core.fsmonitor = a‹U+000A›b‹U+2066›c");
  for (const sentence of [row!.title, row!.message, ...row!.guide!]) assert.doesNotMatch(sentence, /checked/);
  const named = createRepoNotices({
    ...l.options,
    folders: async () => [{ slug: "a", name: `V‮\n${"x".repeat(500)}`, dir: l.bot, own: true }],
  });
  const title = (await named.checks())[0]!.title;
  assert.ok(title.length < 150 && !/[\n‮]/.test(title), title);
});

test("resolveFrom follows a path as the system does", onLinux, async (t) => {
  const l = setup(t);
  mkdirSync(path.join(l.root, "x/y"), { recursive: true });
  symlinkSync(path.join(l.root, "x/y"), path.join(l.bot, "to"));
  assert.equal(await resolveFrom(l.bot, "to/../z"), path.join(l.root, "x/z"));
  assert.equal(await resolveFrom(l.bot, "./gone/../b "), path.join(l.bot, "b "));
  assert.equal(await resolveFrom(l.bot, "/"), "/");
});

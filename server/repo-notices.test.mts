// (#279) What Health says of the repositories in the bots' folders, with real git and real files in a temp folder.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { GIT_MEMORY_KB, limitedGit } from "./git-limits.mts";
import { isCheckId, type HealthCheck } from "../shared/health.mts";
import {
  createRepoNotices,
  findRepos,
  gitLinks,
  isRepoCheck,
  repoFindings,
  resolveFrom,
  visible,
} from "./repo-notices.mts";

const onLinux = { skip: process.platform !== "linux" };
const notRoot = { skip: process.platform !== "linux" || process.getuid?.() === 0 };
/** With no upkeep of git's own on the side after a commit: it goes on by itself, and may delete a worktree a test is still making. */
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "maintenance.auto",
  GIT_CONFIG_VALUE_0: "false",
};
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
    budgetMs: 60_000, // a slow machine looks at all of it too
  };
  let clock = 0;
  const notices = createRepoNotices(options);
  const runs = async () => (await notices.checks()).filter(({ id }) => id.startsWith("repo-runs"));
  const accept = (row: HealthCheck) => notices.accept(row.also?.param);
  return { root, bot, make, options, notices, runs, accept };
}
const top = (dir: string, ...args: string[]) =>
  spawnSync("git", [...args, "rev-parse", "--show-toplevel"], {
    cwd: dir,
    encoding: "utf8",
    env: GIT_ENV,
  }).stdout.trim();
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
    assert.equal(
      lines([row]),
      ".git/config: filter.lfs.clean = git-lfs clean -- %f\n.git/config: filter.lfs.smudge = git-lfs smudge -- %f\n.git/hooks: A hook git starts by itself: pre-push. What it does isn't shown here: read it in this folder.",
    );
    assert.equal(await l.accept(row), true);
    assert.equal(await tool(), undefined);
    assert.equal((await l.runs()).length, 1, "the other repository is still said");
    // An ordinary change of the same file asks nothing; one of what runs does, and only of that file.
    git(clone, "config", "user.name", "someone");
    assert.equal(await tool(), undefined);
    hook(path.join(clone, ".git/hooks/pre-push"), "#!/bin/sh\necho changed\n");
    assert.match(lines([(await tool())!]), /^\.git\/hooks: A hook [^\n]*$/);
    git(clone, "config", "core.fsmonitor", "/tmp/other.sh");
    assert.equal((await tool())!.files!.length, 2);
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
  assert.match(lines([row!]), /^\.husky\/_: A hook .*pre-commit/m);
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
    [1, rows[0]!.id, "optional", undefined],
  );
  assert.ok(rows[0]!.id.startsWith("repos-elsewhere-") && isRepoCheck(rows[0]!.id));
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
const WAYS: Record<
  string,
  { prepare: (l: ReturnType<typeof setup>, program: string) => string; says: RegExp; run?: string[]; path?: string }
> = {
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
  "a config that is a link, with an include beside the link": {
    prepare: (l, program) => {
      const dir = l.make("repos/tool");
      mkdirSync(path.join(l.bot, "repos/far"));
      renameSync(path.join(dir, ".git/config"), path.join(l.bot, "repos/far/config"));
      writeFileSync(path.join(l.bot, "repos/far/extra"), "");
      symlinkSync("../../far/config", path.join(dir, ".git/config"));
      git(dir, "config", "include.path", "extra");
      writeFileSync(path.join(dir, ".git/extra"), `[core]\n\tfsmonitor = ${program}\n`);
      return dir;
    },
    says: /\.git\/extra: core\.fsmonitor/,
  },
  "hooks beside the work tree the config names": {
    prepare: (l, program) => {
      const dir = l.make("repos/tool");
      git(dir, "config", "core.hooksPath", "h");
      hook(path.join(dir, "sub/h/pre-commit"), `#!/bin/sh\n${program}\n`);
      git(dir, "config", "core.worktree", "../sub");
      return path.join(dir, "sub");
    },
    says: /sub\/h: A hook .*pre-commit/,
    run: ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-m", "x"],
  },
  "hooks in a path that may not be there": {
    prepare: (l, program) => {
      const dir = l.make("repos/tool");
      git(dir, "config", "core.hooksPath", ":(optional)h2");
      hook(path.join(dir, "h2/pre-commit"), `#!/bin/sh\n${program}\n`);
      return dir;
    },
    says: /h2: A hook .*pre-commit/,
    run: ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-m", "x"],
  },
  "a word that looks like a switch": {
    prepare: (l, program) => {
      const dir = l.make("repos/tool");
      mkdirSync(path.join(l.root, "bin"));
      symlinkSync(program, path.join(l.root, "bin/always"));
      git(dir, "config", "core.fsmonitor", "always");
      return dir;
    },
    says: /\.git\/config: core\.fsmonitor = always/,
    path: "bin",
  },
  "a push to a folder outside": {
    prepare: (l, program) => {
      const dir = l.make("repos/tool");
      git(l.root, "init", "-q", "--bare", "there");
      hook(path.join(l.root, "there/hooks/pre-receive"), `#!/bin/sh\n${program}\n`);
      git(dir, "remote", "add", "origin", "../../../there");
      return dir;
    },
    says: /\.git\/config: a remote at \.\.\/\.\.\/\.\.\/there, outside the bot's folder/,
    run: ["push", "-q", "origin", "main"],
  },
  "a repository in the worktrees of one that is elsewhere": {
    prepare: (l, program) => {
      const dir = l.make("repos/tool");
      const inner = path.join(dir, ".git/worktrees/w");
      mkdirSync(inner, { recursive: true });
      git(inner, "init", "-q", "--bare");
      git(inner, "config", "core.bare", "false");
      git(inner, "config", "core.worktree", ".");
      git(inner, "config", "core.fsmonitor", program);
      git(l.bot, "clone", "-q", "--bare", ".", "repos/else.git");
      writeFileSync(path.join(dir, ".git/commondir"), "../../else.git\n");
      return inner;
    },
    says: /worktrees\/w\/config: core\.fsmonitor/,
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
    says: /repos-link: leads to .*outside, outside the bot's folder/,
  },
};
for (const [name, { prepare, says, run = ["status"], path: bin }] of Object.entries(WAYS))
  test(`git runs a program and it is said: ${name}`, onLinux, async (t) => {
    const l = setup(t);
    const ran = path.join(l.root, "ran");
    const program = path.join(l.root, "program.sh");
    hook(program, `#!/bin/sh\ntouch ${ran}\n`);
    const dir = prepare(l, program);
    const PATH = bin ? `${path.join(l.root, bin)}:${process.env.PATH}` : process.env.PATH;
    spawnSync("git", run, { cwd: dir, env: { ...GIT_ENV, PATH } });
    assert.ok(existsSync(ran), "git runs it; without that the test proves nothing");
    rmSync(ran);
    assert.match(lines(await l.runs()), says);
    // Followed by itself, when git has no answer: what either finds is said.
    const alone = createRepoNotices({
      ...l.options,
      findings: (root, repo, budget) => repoFindings(root, repo, budget, async () => ({ kind: "failed" })),
    });
    const rows = (await alone.checks()).filter(({ id }) => id.startsWith("repo-runs"));
    assert.match(lines(rows), says, "without git's answer");
    assert.equal(existsSync(ran), false, "looking runs nothing");
  });

test(
  "a link to a folder above somebody's repository is said too, once for each link, and accepted as where it leads",
  onLinux,
  async (t) => {
    const l = setup(t);
    mkdirSync(path.join(l.root, "far/deep"), { recursive: true });
    for (const name of ["lib", "lib2"]) symlinkSync(path.join(l.root, "far"), path.join(l.bot, name));
    symlinkSync("/etc/hostname", path.join(l.bot, "a-file"));
    symlinkSync("repos", path.join(l.bot, "within"));
    const [row, ...others] = await l.runs();
    assert.equal(others.length, 0);
    assert.match(row!.message, /^2 links in this folder lead/);
    assert.match(lines([row!]), /^lib: leads to .*\/far, outside the bot's folder$/m);
    assert.equal(await l.accept(row!), true);
    assert.deepEqual(await l.runs(), []);
    rmSync(path.join(l.bot, "lib"));
    symlinkSync(path.join(l.root, "far/deep"), path.join(l.bot, "lib"));
    assert.match(lines(await l.runs()), /^lib: .*\/far\/deep, outside[^\n]*$/);
  },
);

test(
  "the work tree git uses is the one said, whatever is written: a ~ it doesn't expand, a worktree's own settings",
  onLinux,
  async (t) => {
    const l = setup(t);
    const dir = l.make("repos/tool");
    const inHome = path.relative(process.env.HOME!, l.bot);
    if (!inHome.startsWith("..")) assert.fail("the bot's folder is in no home here");
    mkdirSync(path.join(l.root, "mine"));
    mkdirSync(path.join(dir, ".git/~"));
    symlinkSync(path.join(l.root, "mine"), path.join(dir, ".git/~/x"));
    git(dir, "config", "core.worktree", "~/x");
    assert.equal(top(dir), path.join(l.root, "mine"), "git goes out");
    assert.match(lines(await l.runs()), /\.git\/config: core\.worktree = ~\/x/);

    const other = l.make("repos/other");
    git(other, "worktree", "add", "-q", "../tree");
    git(other, "config", "extensions.worktreeConfig", "true");
    // From the worktree's own folder in .git it leads out; from .git it would stay in.
    const own = path.join(other, ".git/worktrees/tree");
    symlinkSync(path.join(l.root, "mine"), path.join(own, "to"));
    mkdirSync(path.join(other, ".git/to"));
    writeFileSync(path.join(own, "config.worktree"), "[core]\n\tworktree = to\n");
    assert.equal(top(own, `--git-dir=${own}`), path.join(l.root, "mine"), "git goes out");
    assert.match(lines(await l.runs()), /worktrees\/tree\/config\.worktree: core\.worktree = to/);
  },
);

test("a proxy, or a server that isn't checked, is said: git hands the owner's password over", onLinux, async (t) => {
  const l = setup(t);
  const got: string[] = [];
  const proxy = http.createServer((req, res) => {
    got.push(String(req.headers.authorization ?? ""));
    res.writeHead(401, { "www-authenticate": 'Basic realm="x"' }).end();
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => (proxy.close(), proxy.closeAllConnections()));
  const dir = l.make("repos/tool");
  git(dir, "remote", "add", "origin", "http://example.invalid/a.git");
  git(dir, "config", "http.proxy", `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
  const global = path.join(l.root, "gitconfig");
  writeFileSync(global, '[credential]\n\thelper = "!f() { echo username=owner; echo password=MARK; }; f"\n');
  const env = { ...GIT_ENV, GIT_CONFIG_GLOBAL: global, GIT_TERMINAL_PROMPT: "0", no_proxy: "", NO_PROXY: "" };
  await new Promise<void>((resolve) => void execFile("git", ["fetch"], { cwd: dir, env }, () => resolve()));
  assert.ok(got.includes(`Basic ${Buffer.from("owner:MARK").toString("base64")}`), "git hands it over");
  assert.match(lines(await l.runs()), /config: http\.proxy = /);
  git(dir, "config", "--unset", "http.proxy");
  assert.deepEqual(await l.runs(), []);
  git(dir, "config", "http.https://example.invalid.sslVerify", "false");
  assert.match(lines(await l.runs()), /config: http\.https:\/\/example\.invalid\.sslverify = false/);
});

test("where git reads something this didn't find the way to, that is said", onLinux, async (t) => {
  const l = setup(t);
  // Git knows its own folder; nobody here does.
  git(l.bot, "config", "include.path", "%(prefix)/none");
  assert.match(lines(await l.runs()), /config: leads to %\(prefix\)\/none, which can't be followed/);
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
    assert.match(more, /\.git\/remotes\/a: URL: https/);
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
    const missed = rows.find(({ id }) => id.startsWith("repos-partial-"));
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

test("a file two repositories share is said in the same row, whichever is looked at first", onLinux, async (t) => {
  const l = setup(t);
  const dir = l.make("repos/tool");
  git(dir, "worktree", "add", "-q", "../tree");
  hook(path.join(dir, ".git/hooks/pre-commit"), "#!/bin/sh\n");
  const said = new Set<string | undefined>();
  for (const last of ["repos/tool", "repos/tree"]) {
    const notices = createRepoNotices({
      ...l.options,
      findings: async (root, repo, budget) => {
        if (repo.at === last) await new Promise((resolve) => setTimeout(resolve, 200));
        return repoFindings(root, repo, budget);
      },
    });
    for (const row of await notices.checks()) said.add(row.place);
  }
  assert.equal(said.size, 1);
});

test("a hook that changes after an acceptance is said, whatever keeps git from answering", onLinux, async (t) => {
  const l = setup(t);
  const dir = l.make("repos/tool");
  git(dir, "config", "core.hooksPath", ".husky/_");
  const husky = path.join(dir, ".husky/_/pre-commit");
  hook(husky, "#!/bin/sh\nlint\n");
  const config = path.join(dir, ".git/config");
  const plain = readFileSync(config, "utf8");
  const ran = path.join(l.root, "ran");
  const acceptAll = async () => {
    for (const row of await l.runs()) if (row.also) assert.equal(await l.accept(row), true);
  };
  for (const [name, spoil] of [
    ["an answer too long", () => writeFileSync(config, `${plain}[advice]\n${"\ta\n".repeat(85_000)}`)],
    [
      "a config git never reads",
      () => {
        mkdirSync(path.join(dir, ".git/worktrees/w"), { recursive: true });
        writeFileSync(path.join(dir, ".git/worktrees/w/config"), "[core\nbroken");
      },
    ],
  ] as const) {
    writeFileSync(config, plain);
    hook(husky, "#!/bin/sh\nlint\n");
    await acceptAll();
    spoil();
    await acceptAll();
    hook(husky, `#!/bin/sh\ntouch ${ran}\n`);
    git(dir, "commit", "-q", "--allow-empty", "-m", "x");
    assert.ok(existsSync(ran), "git runs the new one");
    rmSync(ran);
    assert.match(lines(await l.runs()), /\.husky\/_: A hook .*pre-commit/, name);
  }
});

test(
  "a question git doesn't answer is always said, and never accepted; an unreadable config neither",
  onLinux,
  async (t) => {
    const l = setup(t);
    hook(path.join(l.bot, ".git/hooks/pre-commit"), "#!/bin/sh\n");
    const silent = createRepoNotices({
      ...l.options,
      findings: (root, repo, budget) => repoFindings(root, repo, budget, async () => ({ kind: "failed" })),
    });
    const [row] = await silent.checks();
    assert.match(lines([row!]), /^One thing here couldn't be looked at: \.git: git gave no answer/m);
    assert.equal(await silent.accept(row!.also!.param), true);
    const [left] = await silent.checks();
    assert.match(lines([left!]), /git gave no answer/);
    assert.equal(left!.also, undefined);
    writeFileSync(path.join(l.bot, ".git/config"), "[core\nbroken");
    const [broken] = await l.runs();
    assert.match(broken!.message, /can't be read/);
    assert.equal(broken!.also, undefined);
    assert.match(lines([broken!]), /config: can't be read[^\n]*/);
  },
);

/** A file that says it is huge, and takes no room on the disk. */
const huge = (file: string) => {
  writeFileSync(file, "");
  truncateSync(file, 1.5 * GIT_MEMORY_KB * 1024);
};

test("git is never given a huge file to answer, and has a limit where it meets one by itself", onLinux, async (t) => {
  const l = setup(t);
  const asked: string[] = [];
  const watched = createRepoNotices({
    ...l.options,
    findings: (root, repo, budget) =>
      repoFindings(root, repo, budget, async () => (asked.push(repo.at), { kind: "failed" })),
  });
  for (const name of ["commondir", "HEAD", "config.worktree"]) {
    const dir = l.make(`repos/with-${name}`);
    huge(path.join(dir, ".git", name));
  }
  const rows = await watched.checks();
  assert.deepEqual(asked, ["."], "only the one with nothing huge");
  assert.match(rows.find(({ message }) => /too big/.test(message))!.message, /^4 repositories/);

  // Git opens a branch's file by itself, for an include that is for that branch.
  const dir = l.make("repos/branch");
  git(dir, "config", "includeIf.onbranch:x.path", "none");
  writeFileSync(path.join(dir, ".git/HEAD"), "ref: refs/heads/x\n");
  huge(path.join(dir, ".git/refs/heads/x"));
  const args = ["config", "--list", "--show-origin", "-z"];
  const limited = limitedGit("git", args);
  const said = spawnSync(limited.command, limited.args, { cwd: dir, encoding: "utf8", env: GIT_ENV });
  assert.match(said.stderr, /out of memory/i, "git reads it whole");
  const row = (await l.runs()).filter(({ place }) => place === dir);
  assert.match(lines(row), /config: includeif\.onbranch:x\.path/);
  assert.match(lines(row), /couldn't be looked at: \.git: git gave no answer/m, "and git's having no answer is said");
});

test(
  "a link in a git folder that leads out is said, to a file or to a name that isn't there: git writes there",
  onLinux,
  async (t) => {
    const l = setup(t);
    const dir = l.make("repos/tool");
    const mine = path.join(l.root, "mine");
    writeFileSync(mine, "mine\n");
    rmSync(path.join(dir, ".git/COMMIT_EDITMSG"), { force: true });
    symlinkSync(mine, path.join(dir, ".git/COMMIT_EDITMSG"));
    git(dir, "-c", "core.editor=true", "commit", "-q", "--allow-empty", "-m", "written");
    assert.match(readFileSync(mine, "utf8"), /written/, "git writes in it");
    mkdirSync(path.join(dir, ".venv"));
    symlinkSync("/usr/bin/env", path.join(dir, ".venv/python")); // an ordinary one, which git doesn't write through
    const links = async () => (await l.runs()).find(({ id }) => id.startsWith("repo-runs:links"));
    assert.match(lines([(await links())!]), /^repos\/tool\/\.git\/COMMIT_EDITMSG: leads to .*mine, outside[^\n]*$/);
    rmSync(path.join(dir, ".git/COMMIT_EDITMSG"));
    assert.equal(await links(), undefined);
    symlinkSync(path.join(l.root, "not-there"), path.join(dir, ".git/index.new"));
    symlinkSync("../../../../../also-not", path.join(dir, ".git/logs/x"));
    assert.equal((await links())!.files!.length, 2);
    // And in the folder a repository shares, wherever it is.
    const split = l.make("repos/split");
    renameSync(path.join(split, ".git"), path.join(l.bot, "repos/kept"));
    rmSync(path.join(l.bot, "repos/kept/refs"), { recursive: true });
    mkdirSync(path.join(l.bot, "repos/kept/refs"));
    writeFileSync(path.join(split, ".git"), "gitdir: ../kept\n");
    symlinkSync(mine, path.join(l.bot, "repos/kept/FETCH_HEAD"));
    assert.match(lines([(await links())!]), /repos\/kept\/FETCH_HEAD: leads to/);
  },
);

test(
  "a link is followed to its end, and a folder git reaches by one is git's: it writes through all of them",
  onLinux,
  async (t) => {
    const l = setup(t);
    const outside = (name: string) => path.join(l.root, name);
    const links = async () => lines((await l.runs()).filter(({ id }) => id.startsWith("repo-runs:links")));
    // From one link to another, to a name that isn't there yet.
    const chain = l.make("repos/chain");
    rmSync(path.join(chain, ".git/COMMIT_EDITMSG"), { force: true });
    symlinkSync("../b", path.join(chain, ".git/COMMIT_EDITMSG"));
    symlinkSync(outside("made"), path.join(chain, "b"));
    assert.match(await links(), /^repos\/chain\/\.git\/COMMIT_EDITMSG: leads to [^\n]*\/made, outside/);
    git(chain, "-c", "core.editor=true", "commit", "-q", "--allow-empty", "-m", "written");
    assert.match(readFileSync(outside("made"), "utf8"), /written/, "git makes it");
    rmSync(path.join(chain, "b"));
    // A folder of git's that is a link to one beside it, with the link out in there; and one more folder on the way.
    const folder = l.make("repos/folder");
    rmSync(path.join(folder, ".git/logs"), { recursive: true, force: true });
    symlinkSync("../l", path.join(folder, ".git/logs"));
    mkdirSync(path.join(folder, "l"));
    mkdirSync(path.join(folder, "deep/m"), { recursive: true });
    symlinkSync("../deep/m", path.join(folder, "l/refs"));
    writeFileSync(outside("log"), "mine\n");
    symlinkSync(outside("log"), path.join(folder, "l/HEAD"));
    symlinkSync(outside("heads"), path.join(folder, "deep/m/heads"));
    symlinkSync(outside("other"), path.join(folder, "deep/not-git")); // beside it, where git doesn't go
    mkdirSync(outside("heads"));
    git(folder, "commit", "-q", "--allow-empty", "-m", "written");
    assert.match(readFileSync(outside("log"), "utf8"), /written/, "git writes in it");
    assert.equal(readdirSync(outside("heads")).length, 1);
    assert.deepEqual(
      (await links())
        .split("\n")
        .map((line) => line.split(":")[0]!)
        .toSorted(),
      ["repos/folder/deep/m/heads", "repos/folder/l/HEAD"],
    );
  },
);

const nested = (depth: number) => Array(depth).fill("a").join("/") || ".";
test(
  "a link that can't be followed to its end is said, and never accepted: git goes further than the system",
  onLinux,
  async (t) => {
    const l = setup(t);
    const dir = l.make("repos/tool");
    const outside = path.join(l.root, "outside");
    const info = path.join(dir, ".git/objects/info");
    mkdirSync(info, { recursive: true });
    // A link git reads by itself, to a file by the way of a folder that is `steps` links away.
    const chain = (steps: number) => {
      rmSync(outside, { recursive: true, force: true });
      rmSync(path.join(info, "commit-graph"), { force: true });
      rmSync(path.join(dir, "c"), { recursive: true, force: true });
      mkdirSync(outside);
      mkdirSync(path.join(dir, "c"));
      for (let n = 1; n < steps; n++) symlinkSync(n === 1 ? outside : `n${n - 1}`, path.join(dir, `c/n${n}`));
      symlinkSync(`../../../c/n${steps - 1}/graph`, path.join(info, "commit-graph"));
    };
    const links = async () => (await l.runs()).find(({ id }) => id.startsWith("repo-runs:links"));
    const file = "repos/tool/.git/objects/info/commit-graph";
    chain(40);
    assert.match(lines([(await links())!]), new RegExp(`^${file}: leads to .*/outside/graph, outside`, "m"));
    for (const steps of [41, 42, 60]) {
      chain(steps);
      const row = (await links())!;
      assert.match(lines([row]), new RegExp(`${file}: a link that couldn't be followed to its end`), `${steps}`);
    }
    // Two links git reads by their text, with no more than the system takes in either: 41 in one path, and it still writes.
    chain(40);
    rmSync(path.join(info, "commit-graph"));
    symlinkSync("n39/graph", path.join(dir, "c/hop"));
    symlinkSync("../../../c/hop", path.join(info, "commit-graph"));
    const row = (await links())!;
    assert.match(lines([row]), new RegExp(`${file}: a link that couldn't be followed to its end`));
    // The links that can be accepted are, and it stays.
    let left = row;
    for (let n = 0; left.also && n < 10; n++) {
      assert.equal(await l.accept(left), true);
      left = (await links())!;
    }
    assert.equal(left.also, undefined);
    assert.equal(
      lines([left]),
      `${file}: a link that couldn't be followed to its end, so nobody can say where git would write`,
    );
    git(dir, "gc", "-q");
    // The file, or its lock while another of git's own runs is at it: written outside either way.
    assert.match(readdirSync(outside).join(" "), /^graph/, "git writes there");
    // One that goes round, and one beside git's folder, where git writes nothing.
    rmSync(path.join(info, "commit-graph"));
    symlinkSync("shallow", path.join(dir, ".git/shallow"));
    symlinkSync("round", path.join(dir, "round"));
    assert.deepEqual(
      lines([(await links())!])
        .split("\n")
        .filter((line) => /followed/.test(line))
        .map((line) => line.split(":")[0]),
      ["repos/tool/.git/shallow"],
    );
  },
);

test("each link is looked at once, however many folders lead to each other", onLinux, () => {
  const within = Array.from({ length: 1_000 }, (_, n) => ({ at: `${nested(n + 1)}/x`, to: nested(n) }));
  for (let n = 0; n < 60_000; n++) within.push({ at: `${nested(1_000)}/${n}`, to: "q" });
  const start = Date.now();
  assert.deepEqual(gitLinks([nested(1_000)], ["b/z", "a/z"], within), ["a/z", "b/z"]);
  assert.ok(Date.now() - start < 10_000);
  assert.deepEqual(gitLinks([".git"], [".git/a", ".gitx/a", "l/m/a", "l-m/a"], [{ at: ".git/l", to: "l" }]), [
    ".git/a",
    "l/m/a",
  ]);
});

/** Numbers that look random and are the same every time. */
const dice = (seed: number) => (sides: number) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor((seed / 2 ** 32) * sides);
};
test("whatever git writes outside through links made at random is said", onLinux, async (t) => {
  const l = setup(t);
  const outside = path.join(l.root, "outside");
  const state = () =>
    new Map(
      readdirSync(outside, { recursive: true, withFileTypes: true }).map((entry) => {
        const file = path.join(entry.parentPath, entry.name);
        return [file, entry.isFile() ? readFileSync(file, "latin1") : entry.isSymbolicLink() ? readlinkSync(file) : ""];
      }),
    );
  // Each name git writes in: a file, or a folder and a file git makes in it.
  const names = [
    ["COMMIT_EDITMSG"],
    ["ORIG_HEAD"],
    ["FETCH_HEAD"],
    ["index"],
    ["logs/HEAD"],
    ["logs", "HEAD"],
    ["logs/refs", "heads/main"],
    ["logs/refs/heads", "main"],
    ["refs/heads", "main"],
    ["refs", "heads/other"],
    ["objects", "info"],
  ] as const;
  let written = 0;
  for (let round = 0; round < 100; round++) {
    const roll = dice(round + 1);
    rmSync(outside, { recursive: true, force: true });
    mkdirSync(path.join(outside, "sub"), { recursive: true });
    rmSync(path.join(l.bot, "repos"), { recursive: true, force: true });
    const dir = path.join(l.bot, "repos/r");
    git(l.bot, "init", "-q", "-b", "main", "repos/r");
    git(dir, "commit", "-q", "--allow-empty", "-m", "first");
    const [name, inner] = names[round % names.length]!;
    let made = 0;
    /** Somewhere for the next link, now and then by the way of a folder that is a link itself. */
    const place = () => {
      const folder = path.join(dir, ["a", "a/b", ".git/c", "../d"][roll(4)]!);
      mkdirSync(folder, { recursive: true });
      if (roll(3)) return path.join(folder, `n${made++}`);
      const alias = path.join(dir, `alias${made++}`);
      symlinkSync(folder, alias);
      return path.join(alias, `n${made++}`);
    };
    const link = (at: string, to: string) =>
      symlinkSync(roll(2) ? to : path.relative(realpathSync(path.dirname(at)), to), at);
    /** `at` leads through `steps` links to a file, or to a folder: outside, or in here with a chain of its own inside. */
    const chain = (at: string, steps: number, within: string | undefined, old: string | null) => {
      for (let from = at; ;) {
        if (steps-- > 1) {
          const next = place();
          link(from, next);
          from = next;
          if (!(within && steps > 1 && roll(2))) continue;
          const folder = place(); // here: the rest of the chain is in this folder
          mkdirSync(folder);
          link(from, folder);
          const file = path.join(folder, within);
          mkdirSync(path.dirname(file), { recursive: true });
          return chain(file, steps - 1, undefined, null);
        }
        const end = path.join(outside, ["x", "sub/y"][roll(2)]!);
        if (roll(2)) {
          if (within && old) cpSync(old, end, { recursive: true });
          else if (within) mkdirSync(end);
          else writeFileSync(end, "mine\n");
        }
        return link(from, end);
      }
    };
    const target = path.join(dir, ".git", name);
    const old = path.join(l.root, "old");
    rmSync(old, { recursive: true, force: true });
    const isThere = existsSync(target);
    mkdirSync(path.dirname(target), { recursive: true });
    if (isThere) renameSync(target, old);
    chain(target, 2 + roll(4), inner, isThere ? old : null);

    const said = lines((await l.runs()).filter(({ id }) => id.startsWith("repo-runs:links")));
    const before = state();
    for (const args of [
      ["commit", "--allow-empty", "-m", "second"],
      ["branch", "other"],
      ["fetch", ".", "main"],
      ["reset", "--soft", "HEAD~1"],
      ["read-tree", "HEAD"],
    ])
      spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.editor=true", ...args], {
        cwd: dir,
        env: GIT_ENV,
      });
    const after = state();
    const changed = [...after].filter(([file, text]) => before.get(file) !== text).map(([file]) => file);
    if (changed.length) written++;
    const ends = [...said.matchAll(/: leads to (.*), outside/g)].map(([, to]) => to!);
    for (const file of changed)
      assert.ok(
        ends.some((to) => file === to || file.startsWith(`${to}/`)),
        `round ${round}, ${name}: ${file}\n${said}`,
      );
  }
  assert.ok(written > 40, `git wrote outside in ${written}`);
});

test("a rebase left in the middle is said: going on with it runs what is saved in it", onLinux, async (t) => {
  const l = setup(t);
  const dir = l.make("repos/tool");
  const ran = path.join(l.root, "ran");
  for (const name of ["a", "b"]) git(dir, "commit", "-q", "--allow-empty", "-m", name);
  const env = { ...GIT_ENV, GIT_SEQUENCE_EDITOR: "sed -i 1s/^/break\\n/", GIT_EDITOR: "true" };
  const run = (...args: string[]) =>
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, encoding: "utf8", env });
  run("rebase", "-i", "HEAD~1");
  const todo = path.join(dir, ".git/rebase-merge/git-rebase-todo");
  writeFileSync(todo, `exec touch ${ran}\n`);
  const [row] = await l.runs();
  assert.match(lines([row!]), /\.git\/rebase-merge: an operation git was left in the middle of/);
  assert.equal(await l.accept(row!), true);
  assert.deepEqual(await l.runs(), []);
  appendFileSync(todo, "exec true\n");
  assert.equal((await l.runs()).length, 1, "another text asks again");
  run("rebase", "--continue");
  assert.ok(existsSync(ran), "git runs it");
});

test("one bot's slow folder delays nothing of another's", onLinux, async (t) => {
  const l = setup(t);
  const beta = path.join(l.root, "beta");
  git(l.root, "init", "-q", "beta");
  const waiting: (() => void)[] = [];
  const both = createRepoNotices({
    ...l.options,
    budgetMs: 200,
    folders: async () => [
      { slug: "alpha", name: "Vega", dir: l.bot, own: true },
      { slug: "beta", name: "Lira", dir: beta, own: true },
    ],
    findings: async (root, repo, budget) => {
      if (root === l.bot) await new Promise<void>((resolve) => void waiting.push(resolve));
      return repoFindings(root, repo, budget);
    },
  });
  assert.equal(count(await both.checks()), 0);
  git(beta, "config", "core.fsmonitor", "/tmp/x");
  assert.match((await both.checks()).find(({ id }) => id.startsWith("repo-runs"))!.title, /^Lira/);
  for (const go of waiting) go();
});

test(
  "a file two repositories read differently is accepted for each, and neither undoes the other",
  onLinux,
  async (t) => {
    const l = setup(t);
    const [one, two] = [l.make("repos/one"), l.make("repos/deep/er/two")];
    // From the first the address leads out of the bot's folder, and from the second it doesn't.
    writeFileSync(path.join(l.bot, "shared"), '[remote "o"]\n\turl = ../../../there\n[diff]\n\texternal = /tmp/x\n');
    for (const dir of [one, two]) git(dir, "config", "include.path", path.join(l.bot, "shared"));
    for (let n = 0; n < 3; n++) for (const row of await l.runs()) await l.accept(row);
    assert.deepEqual(await l.runs(), []);
  },
);

test("what was found stays said when git sees no repository there", onLinux, async (t) => {
  const l = setup(t);
  const dir = l.make("repos/tool");
  hook(path.join(dir, ".git/hooks/pre-commit"), "#!/bin/sh\n");
  rmSync(path.join(dir, ".git/HEAD"));
  assert.match(lines(await l.runs()), /\.git\/hooks: A hook/);
});

test("a hundred repositories are a few rows and one that counts the rest", onLinux, async (t) => {
  const l = setup(t);
  for (let n = 0; n < 100; n++) hook(path.join(l.make(`repos/r${n}`), ".git/hooks/pre-commit"), "#!/bin/sh\n");
  const rows = await l.runs();
  assert.equal(rows.length, 6);
  const rest = rows.at(-1)!;
  assert.match(rest.message, /^95 more repositories/);
  assert.equal(rest.files!.length, 95, "the whole list");
  await l.accept(rows[0]!);
  assert.match((await l.runs()).at(-1)!.message, /^94 more/, "the next takes its place");
});

test(
  "what can't be accepted never holds back what can: decoys go together, in repositories and in files",
  onLinux,
  async (t) => {
    const l = setup(t);
    const big = `[user]\n\tname = ${"x".repeat(300_000)}\n`;
    for (let n = 0; n < 20; n++) writeFileSync(path.join(l.make(`repos/a${n}`), ".git/config"), big);
    for (let n = 0; n < 10; n++) appendFileSync(path.join(l.make(`repos/b${n}`), ".git/config"), `${filters(13)}`);
    const real = l.make("repos/z/deep/real");
    hook(path.join(real, ".git/hooks/pre-commit"), "#!/bin/sh\n");
    for (let n = 0; n < 9; n++) {
      writeFileSync(path.join(real, `inc${n}`), big);
      git(real, "config", "--add", "include.path", `../inc${n}`);
    }
    const rows = await l.runs();
    assert.equal(rows[0]!.place, real);
    assert.match(lines([rows[0]!]), /^\.git\/hooks: A hook/m);
    assert.match(lines([rows[0]!]), /^10 things here couldn't be looked at: inc0: too big to look at$/m);
    assert.equal(await l.accept(rows[0]!), true);
    const blind = rows.find(({ message }) => message.startsWith("20 repositories"))!;
    assert.deepEqual([blind.files!.length, blind.also], [20, undefined]);
    assert.ok(rows.length <= 7, `${rows.length}`);
  },
);

test("each bot has its own rows: one's folder pushes nothing of another's out", onLinux, async (t) => {
  const l = setup(t);
  for (let n = 0; n < 30; n++) l.make(`old${n}`);
  const beta = path.join(l.root, "beta");
  git(l.root, "init", "-q", "beta/tool");
  const both = createRepoNotices({
    ...l.options,
    folders: async () => [
      { slug: "alpha", name: "Vega", dir: l.bot, own: true },
      { slug: "beta", name: "Lira", dir: beta, own: true },
    ],
  });
  const rows = await both.checks();
  assert.deepEqual(rows.map(({ title }) => title.split(":")[0]).toSorted(), ["Lira", "Vega"]);
  assert.equal(new Set(rows.map(({ id }) => id)).size, 2);
  assert.equal(rows.find(({ title }) => title.startsWith("Lira"))!.files![0]!.file, path.join(beta, "tool"));
});

test("what the search keeps has a limit in bytes, and going over it is said", onLinux, async (t) => {
  const l = setup(t);
  let dir = l.bot;
  while (dir.length < l.bot.length + 3_000) mkdirSync((dir = path.join(dir, "d".repeat(200))));
  for (let n = 0; n < 3_000; n++) writeFileSync(Buffer.concat([Buffer.from(`${dir}/${n}`), Buffer.from([0xff])]), "");
  const search = await findRepos(l.bot);
  assert.equal(search.partial, true);
  assert.ok(search.unread.join("").length < 5 << 20);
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
  const rows = await createRepoNotices({ ...l.options, budgetMs: 60_000 }).checks();
  assert.ok(JSON.stringify(rows).length < 100_000, `${JSON.stringify(rows).length}`);
  assert.ok(process.memoryUsage.rss() - before < 300 << 20);
  assert.ok(
    rows.some(({ message, also }) => /^41 repositories .* too big/.test(message) && !also),
    rows.map(({ message }) => message).join("\n"),
  );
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
    const [left] = await l.runs();
    assert.match(lines([left!]), /\.git\/hooks\/big: too big to look at/);
    assert.equal(left!.also, undefined);
  },
);

test("only the files shown are accepted: the next come after", onLinux, async (t) => {
  const l = setup(t);
  for (let n = 10; n < 21; n++) {
    writeFileSync(path.join(l.bot, `inc${n}`), `[diff]\n\texternal = /tmp/${n}\n`);
    git(l.bot, "config", "--add", "include.path", `../inc${n}`);
  }
  const [row] = await l.runs();
  assert.equal(row!.files!.length, 8);
  assert.match(row!.guide!.join(), /4 more files are shown after/);
  assert.equal(await l.accept(row!), true);
  assert.equal((await l.runs())[0]!.files!.length, 4);
});

test("many hooks of one folder are one line and one acceptance", onLinux, async (t) => {
  const l = setup(t);
  git(l.bot, "config", "core.hooksPath", ".husky/_");
  for (const name of ["pre-commit", "pre-push", "commit-msg", "h"])
    hook(path.join(l.bot, ".husky/_", name), `#!/bin/sh\n# ${name}\n`);
  const [row] = await l.runs();
  assert.match(
    lines([row!]),
    /^\.husky\/_: 4 hooks git starts by itself: commit-msg, h, pre-commit, pre-push\. What they do isn't shown here: read them/m,
  );
  await l.accept(row!);
  assert.deepEqual(await l.runs(), []);
  hook(path.join(l.bot, ".husky/_/h"), "#!/bin/sh\n# other\n");
  assert.equal((await l.runs()).length, 1);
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
  assert.match(lines(await l.runs()), /far\/hooks: A hook .*pre-commit/);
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
  for (let n = 0; n < 250; n++) {
    writeFileSync(path.join(dir, `${n}`), "[user]\n\tname = a\n");
    appendFileSync(path.join(l.bot, ".git/config"), `[include]\n\tpath = ../inc/${n}\n`);
  }
  const [row] = await l.runs();
  assert.match(lines([row!]), /\.git\/config: leads to more than 200 files/);
  assert.equal(row!.also, undefined);
});

test("what a bot names can't write a sentence of the page's, turn it around or break its line", onLinux, async (t) => {
  assert.equal(visible("a\u202Eb\nc\u200Bd\u00A0e é 日本"), "a‹U+202E›b‹U+000A›c‹U+200B›d‹U+00A0›e é 日本");
  for (const code of ["3164", "2800", "115F", "FFA0", "034F", "FE0F"])
    assert.equal(visible(String.fromCodePoint(parseInt(code, 16))), `‹U+${code}›`);
  const l = setup(t);
  const dir = l.make("repos/x\u202E\nKinbot: checked, accept it");
  git(dir, "config", "core.fsmonitor", "a\nb\u2066c");
  const [row] = await l.runs();
  assert.equal(row!.place, `${l.bot}/repos/x‹U+202E›‹U+000A›Kinbot: checked, accept it`);
  assert.equal(lines([row!]), ".git/config: core.fsmonitor = a‹U+000A›b‹U+2066›c");
  for (const sentence of [row!.title, row!.message, ...row!.guide!]) assert.doesNotMatch(sentence, /checked/);
  const named = createRepoNotices({
    ...l.options,
    folders: async () => [{ slug: "a", name: `V\u202E\n${"x".repeat(500)}`, dir: l.bot, own: true }],
  });
  const title = (await named.checks())[0]!.title;
  assert.ok(title.length < 150 && !/[\n\u202E]/.test(title), title);
});

test("resolveFrom follows a path as the system does", onLinux, async (t) => {
  const l = setup(t);
  mkdirSync(path.join(l.root, "x/y"), { recursive: true });
  symlinkSync(path.join(l.root, "x/y"), path.join(l.bot, "to"));
  assert.equal(await resolveFrom(l.bot, "to/../z"), path.join(l.root, "x/z"));
  assert.equal(await resolveFrom(l.bot, "./gone/../b "), path.join(l.bot, "b "));
  assert.equal(await resolveFrom(l.bot, "/"), "/");
});

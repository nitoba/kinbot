// (#279) With real bubblewrap and the real wrapper, `sh` in Claude's place, in a temp HOME: a bot's own repository keeps its settings and
// hooks, its ordinary git goes on, its clones work in `repos/`, and a new repository elsewhere is refused with where to go.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { commitFiles, ensureBotGitRepo } from "./bot-git.mts";
import { installSessionGit, REPOS_DIR } from "./bot-repos.mts";
import { renderAgentsMd } from "./bot-template.mts";
import {
  bwrapStatus,
  installWrapper,
  isolationPlan,
  renderWrapper,
  writeBotWorktrees,
  type IsolationPaths,
} from "./isolation.mts";
import { ownersConversations } from "./people-lock-testkit.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && (bwrap.ok ? "" : bwrap.reason) };
const ENV = {
  PATH: process.env.PATH!,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
};

function install(t: TestContext, { project = false } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "bot-repos-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = path.join(kinbotHome, "bots");
  const alpha = path.join(botsRoot, "alpha");
  const own = path.join(root, "project");
  const paths: IsolationPaths = {
    home,
    kinbotHome,
    botsRoot,
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
    runtimeDir: path.join(root, "run"),
    ...(project ? { adoptedProjects: [own] } : {}),
  };
  const plan = isolationPlan(paths);
  for (const dir of [...plan.required, alpha, own]) mkdirSync(dir, { recursive: true });
  writeFileSync(paths.vaultKeyFile, "key");
  const git = (cwd: string, ...args: string[]) => {
    const run = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...ENV, HOME: home } });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  for (const dir of [alpha, own]) {
    writeFileSync(path.join(dir, "notes.md"), "notes\n");
    writeFileSync(path.join(dir, ".gitignore"), `/${REPOS_DIR}/\n`);
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "first");
  }
  ownersConversations(plan);
  /** Runs `script` in a session the wrapper starts in `cwd`. */
  const session = (cwd: string, script: string) => {
    const fake = path.join(root, "fake-claude");
    writeFileSync(fake, `#!/bin/sh\n${script}\n`);
    chmodSync(fake, 0o755);
    const binDir = path.join(kinbotHome, "bin");
    const wrapper = installWrapper({
      binDir,
      script: renderWrapper({
        bwrap: (bwrap as { bwrap: string }).bwrap,
        claude: fake,
        plan,
        gitFirst: installSessionGit(binDir),
      }),
    });
    const run = spawnSync(wrapper, [], { cwd, encoding: "utf8", env: { ...ENV, HOME: home } });
    return { status: run.status, out: run.stdout, err: run.stderr };
  };
  return { root, home, paths, plan, alpha, own, git, session };
}

test("a bot's ordinary git goes on in its folder, and everything works in repos/", needsBwrap, (t) => {
  const l = install(t);
  for (const script of [
    "git status && git diff && git log -1 && git config user.name || true",
    "echo a >> notes.md && git add -A && git commit -qm second && git show --stat",
    "git branch x && git switch -c y && git switch main && git branch -d x && git branch -D y",
    "echo b >> notes.md && git stash && git stash pop && git checkout notes.md && git tag v1 && git config --list && git remote -v",
    "git switch -c topic && echo c > c && git add c && git commit -qm c && git switch main && git merge topic && git rebase topic",
    `git clone -q . ${REPOS_DIR}/one && cd ${REPOS_DIR}/one && git config user.name z && git remote add z /z && git switch -c n && git branch -m m && echo x > .git/hooks/pre-push`,
    `cd ${REPOS_DIR} && git clone -q ../ two && git init -q three && git -C three config a.b c`,
    `git init -q ${REPOS_DIR}/four && git clone -q -b main --depth 1 "file://$PWD" ${REPOS_DIR}/five`,
    `cd ${REPOS_DIR}/one && git -c protocol.file.allow=always submodule add -q "$PWD/../two" sub && git worktree add -q ../wt`,
    `git worktree add -q ${REPOS_DIR}/tree && git worktree remove ${REPOS_DIR}/tree`,
    `git init -qb main ${REPOS_DIR}/six && git worktree add -qfb seven ${REPOS_DIR}/seven`,
    `git fetch -q ${REPOS_DIR}/one +refs/heads/*:refs/remotes/o/* && git switch -c eight o/main && git checkout -b nine o/main && git switch main`,
  ]) {
    const run = l.session(l.alpha, `set -e; ${script}`);
    assert.equal(run.status, 0, `${script}\n${run.err}`);
    assert.doesNotMatch(run.err, /could not write config/, script);
  }
  assert.equal(l.git(l.alpha, "status", "--porcelain"), "");
});

test("a new repository outside repos/ is refused with where to go, and nothing is made", needsBwrap, (t) => {
  const l = install(t);
  for (const [script, made] of [
    ["git clone -q . copy", "copy"],
    ["git clone -q --depth 1 -b main file://$PWD", "alpha"],
    ["git clone -q https://example.invalid/a/tool.git", "tool"],
    ["mkdir -p d && cd d && git clone -q .. deep/er", "d/deep"],
    [`git clone -q . ${REPOS_DIR}/../copy`, "copy"],
    ["git -C . init -q inner", "inner"],
    ["mkdir -p e && cd e && git init -q", "e/.git"],
    ["git worktree add -q tree", "tree"],
    ["git worktree add -fb topic tree", "tree"],
    ["git init -qb main inner", "inner"],
    ["git init -qbmain inner", "inner"],
    [`git init -q ${REPOS_DIR}`, `${REPOS_DIR}/.git`],
  ] as const) {
    const run = l.session(l.alpha, script);
    assert.equal(run.status, 128, script);
    assert.ok(run.err.includes(`${l.alpha}/${REPOS_DIR}/<name>`), `${script}\n${run.err}`);
    assert.equal(existsSync(path.join(l.alpha, made)), false, script);
  }
  const sub = l.session(l.alpha, "git submodule add ./x x");
  assert.match(sub.err, /clone it in .*repos\/<name> instead/);
});

test(
  "the settings and hooks of the bot's own repository can't be changed, and a command that would says what to do",
  needsBwrap,
  (t) => {
    const l = install(t);
    const config = readFileSync(path.join(l.alpha, ".git", "config"), "utf8");
    for (const [script, words] of [
      ["git config user.name z", /git -c <name>=<value>/],
      ["git config set user.name z", /git -c <name>=<value>/],
      ["git config --unset core.bare", /locked/],
      ["git remote add o /x", /in a clone in repos\//],
      ["git branch -u main", /git pull <remote> <branch>/],
      ["git branch --set-upstream-to=main", /git pull <remote> <branch>/],
      ["git branch -m new", /git switch -c <new>/],
      ["git push -u /x main", /Push without -u/],
      ["git push -qu /x main", /Push without -u/],
      ["git switch -c x -t main", /without -t/],
    ] as const) {
      const run = l.session(l.alpha, script);
      assert.equal(run.status, 128, script);
      assert.match(run.err, words, script);
    }
    // Without the session's git, and without git at all.
    for (const script of [
      "/usr/bin/git config user.name z",
      "echo x >> .git/config",
      "rm .git/config",
      "mv .git/config .git/c",
      "echo x > .git/hooks/pre-commit",
      "rm -r .git/hooks",
      "mv .git/hooks .git/h",
      "mv .git old",
    ])
      assert.notEqual(l.session(l.alpha, script).status, 0, script);
    assert.equal(readFileSync(path.join(l.alpha, ".git", "config"), "utf8"), config);
    assert.equal(existsSync(path.join(l.alpha, ".git", "hooks", "pre-commit")), false);
  },
);

test("a repository with no hooks folder gets an empty one, locked", needsBwrap, (t) => {
  const l = install(t);
  rmSync(path.join(l.alpha, ".git", "hooks"), { recursive: true });
  assert.notEqual(l.session(l.alpha, "mkdir -p .git/hooks && echo x > .git/hooks/pre-commit").status, 0);
  assert.equal(existsSync(path.join(l.alpha, ".git", "hooks", "pre-commit")), false);
});

test(
  "a worktree of the bot's: its work goes on, whose it is and the repository's settings are held",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const tree = path.join(l.home, ".t3", "worktrees", "alpha", "topic");
    mkdirSync(path.dirname(tree), { recursive: true });
    l.git(l.alpha, "worktree", "add", "-q", "-b", "topic", tree);
    await writeBotWorktrees(l.plan, new Map([[tree, l.alpha]]) as never);
    const work = l.session(tree, "set -e; echo a > a; git add a; git commit -qm a; git status");
    assert.equal(work.status, 0, work.err);
    for (const script of [
      "echo gitdir: /x > .git",
      "rm .git",
      "mv .git g",
      `echo x >> ${l.alpha}/.git/config`,
      `echo x > ${l.alpha}/.git/hooks/pre-commit`,
      `echo /x > ${l.alpha}/.git/worktrees/topic/commondir`,
      `rm ${l.alpha}/.git/worktrees/topic/commondir`,
      "git config user.name z",
      "git init -q in",
    ])
      assert.notEqual(l.session(tree, script).status, 0, script);
  },
);

test("a bot made from a project, and the owner's own session, keep the git they had", needsBwrap, (t) => {
  const l = install(t, { project: true });
  const run = l.session(
    l.own,
    "set -e; git config user.name z; git remote add o /x; echo x > .git/hooks/pre-commit; git init -q inner; git branch -m new; command -v git",
  );
  assert.equal(run.status, 0, run.err);
  assert.doesNotMatch(run.out, /git-first/);
});

test("the bot is told in one line, and its repository leaves the clones out", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "bot-repos-ignore-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  await ensureBotGitRepo(root);
  assert.doesNotMatch(readFileSync(path.join(root, ".gitignore"), "utf8"), /repos/);
  await ensureBotGitRepo(root, true);
  await ensureBotGitRepo(root, true);
  assert.equal(readFileSync(path.join(root, ".gitignore"), "utf8").match(/^\/repos\/$/gm)?.length, 1);
  // A bot that already versions a repos/ of its own keeps it.
  const own = path.join(root, "own");
  mkdirSync(path.join(own, "repos"), { recursive: true });
  await ensureBotGitRepo(own);
  writeFileSync(path.join(own, "repos", "list.md"), "x");
  await commitFiles(own, ["repos/list.md"], "mine");
  await ensureBotGitRepo(own, true);
  assert.doesNotMatch(readFileSync(path.join(own, ".gitignore"), "utf8"), /repos/);
  const args = { bot: { slug: "a", name: "A" }, settings: {}, botsRoot: "/b" } as never as Parameters<
    typeof renderAgentsMd
  >[0];
  assert.doesNotMatch(renderAgentsMd(args), /repos\/<name>/);
  assert.equal(renderAgentsMd({ ...args, reposDir: REPOS_DIR }).match(/^- .*repos\/<name>/gm)?.length, 1);
});

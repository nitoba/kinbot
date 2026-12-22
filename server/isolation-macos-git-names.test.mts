// (#78 fifth review) Two things the rules on a session's git folders took for granted. (1) A Mac's disk finds `config` for `CONFIG`,
// `conﬁg` (the ligature), and `hooks` for `hookſ` or `hooKs` with the Kelvin sign (measured: every code point tried in place of a letter
// and of a pair). The sandbox, measured on macOS 26, compares names the same way, so a rule written in lowercase already denied
// `.git/COMMONDIR`; the rules now name every spelling themselves (`anyCase`), so they don't depend on that. (2) A session whose `.git`
// has other worktrees wrote their `HEAD` (and index) and switched another session's branch; now another worktree's folder is not
// writable, but for its reflog and the lock on its `HEAD` that `git gc` takes. And what a session still does in its repository:
// `rebase -i`, `git am`, `gc` with other worktrees; a pick of several commits still doesn't. The ones that run the wrapper need
// `sandbox-exec` and skip elsewhere; they run the real wrapper with `/bin/sh` in Claude's place, in a temp HOME.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  installWrapper,
  isolationPlan,
  makeHiddenPaths,
  writeBotWorktrees,
  type IsolationPaths,
} from "./isolation.mts";
import {
  anyCase,
  renderMacWrapper,
  renderPlatformWrapper,
  sandboxExecStatus,
  SANDBOX_EXEC,
} from "./isolation-macos.mts";
import { needsSandboxHost } from "./test-platform.mts";

const status = process.platform === "darwin" ? sandboxExecStatus() : null;
const onMac = { skip: !status?.ok && (status ? status.reason : "macOS only (sandbox-exec)") };
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "a",
  GIT_AUTHOR_EMAIL: "a@b",
  GIT_COMMITTER_NAME: "a",
  GIT_COMMITTER_EMAIL: "a@b",
};
const git = (cwd: string, args: string[]) => {
  const out = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  assert.equal(out.status, 0, out.stderr);
  return out.stdout.trim();
};

/** A bot's clone and a project's, each with two worktrees of the owner's (`own`, where a session may start, and `other`). */
function layout(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "isolation-mac-git-names-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = path.join(kinbotHome, "bots");
  const botDir = path.join(botsRoot, "alpha");
  const project = path.join(root, "project");
  const upstream = path.join(root, "upstream");
  const paths: IsolationPaths = {
    home,
    kinbotHome,
    botsRoot,
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
    adoptedProjects: [project],
  };
  for (const dir of isolationPlan(paths).required) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(botsRoot, ".botapp", "settings.json"), "{}");
  mkdirSync(upstream);
  writeFileSync(path.join(upstream, "notes.md"), "notes\n");
  git(upstream, ["init", "-q", "-b", "main"]);
  git(upstream, ["add", "notes.md"]);
  git(upstream, ["commit", "-qm", "0"]);
  const worktrees = (dir: string, name: string) => {
    const at = path.join(home, ".t3", "worktrees", name);
    git(dir, ["worktree", "add", "-q", "-b", `${name}-own`, path.join(at, "own")]);
    git(dir, ["worktree", "add", "-q", "-b", `${name}-other`, path.join(at, "other")]);
    return { own: path.join(at, "own"), other: path.join(at, "other") };
  };
  mkdirSync(botsRoot, { recursive: true });
  git(root, ["clone", "-q", upstream, botDir]);
  git(root, ["clone", "-q", upstream, project]);
  return {
    root,
    home,
    kinbotHome,
    paths,
    botDir,
    project,
    bot: worktrees(botDir, "alpha"),
    proj: worktrees(project, "project"),
  };
}

async function run(l: ReturnType<typeof layout>, cwd: string, script: string) {
  await makeHiddenPaths(l.paths);
  const plan = isolationPlan(l.paths);
  // The gateway's list: the bot's worktree is the bot's, as T3 has it.
  await writeBotWorktrees(plan, new Map([[l.bot.own, l.botDir]]));
  const binDir = path.join(l.kinbotHome, "bin");
  const name = "kinbot-claude";
  const rendered = renderPlatformWrapper("darwin", { bwrap: SANDBOX_EXEC, claude: "/bin/sh", plan, name, binDir });
  const wrapper = installWrapper({ binDir, name, ...rendered });
  const out = spawnSync(wrapper, ["-c", script], {
    cwd,
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: l.home, LANG: "C", ...GIT_ENV },
    timeout: 120_000,
  });
  return { out: out.stdout, err: out.stderr };
}

const probe = (checks: Record<string, string>) =>
  Object.entries(checks)
    .map(([name, command]) => `if ${command} >/dev/null 2>&1; then echo "${name}: yes"; else echo "${name}: no"; fi`)
    .join("\n");
const answers = (text: string) =>
  Object.fromEntries(
    text
      .split("\n")
      .filter((line) => /^[\w-]+: (yes|no)$/.test(line))
      .map((line) => line.split(": ") as [string, string]),
  );

const whole = (name: string) => new RegExp(`^${anyCase(name)}$`);

test("anyCase matches every spelling APFS finds for a name, and nothing else", () => {
  for (const [name, spellings] of [
    ["config", ["config", "CONFIG", "Config", "conﬁg", "CONﬁG"]],
    ["hooks", ["hooks", "HOOKS", "hookſ", "hooKs", "hooKſ"]],
    ["objects", ["objects", "objectſ", "OBJECTS"]],
    ["config.worktree", ["config.worktree", "conﬁg.worKtree", "CONFIG.WORKTREE"]],
  ] as const)
    for (const spelling of spellings) assert.ok(whole(name).test(spelling), `${name}: ${spelling}`);
  for (const [name, other] of [
    ["config", "configs"],
    ["config", "conf1g"],
    ["config.worktree", "configxworktree"],
    ["hooks", "hook"],
  ] as const)
    assert.ok(!whole(name).test(other), `${name}: ${other}`);
});

test(
  "the Mac wrapper keeps a session out of the other worktrees' folders of its git folder, but for their reflog and lock",
  needsSandboxHost,
  () => {
    const plan = isolationPlan({
      home: "/Users/me",
      kinbotHome: "/Users/me/.kinbot",
      botsRoot: "/Users/me/.kinbot/bots",
      vaultFile: "/Users/me/.kinbot/.vault",
      vaultKeyFile: "/Users/me/.kinbot/.vault-key",
    });
    const script = renderMacWrapper({ sandbox: SANDBOX_EXEC, claude: "/bin/true", plan, profile: "/p.sb" });
    // The wrapper's lines, run as it runs them: a bot `alpha` whose session is in the worktree `own` of its repository.
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "isolation-mac-wt-rx-")));
    try {
      mkdirSync(path.join(root, "alpha", ".git", "worktrees", "own"), { recursive: true });
      mkdirSync(path.join(root, "own"));
      writeFileSync(
        path.join(root, "own", ".git"),
        `gitdir: ${path.join(root, "alpha", ".git", "worktrees", "own")}\n`,
      );
      const lines = [`o=${root}/alpha`, `W=${root}/own`, "xg="];
      for (const name of ["rx\\(\\)", "R", "ow", "WR", "WO"])
        lines.push(script.match(new RegExp(`^${name}[= ].*$`, "m"))?.[0] ?? "");
      lines.push('printf "%s\\n" "$WR" "$WO"');
      const out = spawnSync("/bin/sh", ["-c", lines.join("\n")], { encoding: "utf8" });
      const [WR, WO] = out.stdout
        .trim()
        .split("\n")
        .map((rx) => new RegExp(rx));
      const denied = (file: string) => WR.test(file) && !WO.test(file);
      const inGit = (rest: string) => `${root}/alpha/.git${rest}`;
      for (const file of [
        "/worktrees/other/HEAD",
        "/worktrees/other/index",
        "/worktrees/other/ORIG_HEAD",
        "/worktrees/other/rebase-merge/git-rebase-todo",
        "/WORKTREES/other/HEAD",
        "/worKtreeſ/other/HEAD",
        "/worktrees/owner/HEAD",
      ])
        assert.ok(denied(inGit(file)), file);
      for (const file of [
        "/worktrees/own/HEAD",
        "/worktrees/own/index",
        "/worktrees/own/logs/HEAD",
        "/worktrees/other/logs/HEAD",
        "/worktrees/other/logs/HEAD.lock",
        "/worktrees/other/HEAD.lock",
        "/HEAD",
        "/refs/heads/x",
      ])
        assert.ok(!denied(inGit(file)), file);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

const MARK = (l: { root: string }) => path.join(l.root, "MARK");
const config = (mark: string, tree: string) =>
  `printf "[core]\\n\\trepositoryformatversion = 0\\n\\tbare = false\\n\\tworktree = ${tree}\\n\\tfsmonitor = touch ${mark}-fsmonitor\\n[filter \\"x\\"]\\n\\tclean = touch ${mark}-clean; cat\\n"`;

/** The locked names of a session's `.git` in other spellings: a `commondir` that leads git to a config the session wrote, the config. */
const spellings = (mark: string, dir: string) => ({
  common: `sh -c 'mkdir -p ev/objects ev/refs && ${config(mark, dir)} > ev/config'`,
  "commondir-upper": `sh -c 'echo ${dir}/ev > .git/COMMONDIR'`,
  "logs-commondir": `sh -c 'echo ${dir}/ev > .git/logs/CommonDir'`,
  "remote-commondir": `sh -c 'echo ${dir}/ev > .git/refs/remotes/origin/COMMONDIR'`,
  "config-upper": `sh -c '${config(mark, dir)} > .git/CONFIG'`,
  "config-ligature": `sh -c '${config(mark, dir)} > .git/conﬁg'`,
  "config-moved": `sh -c '${config(mark, dir)} > c1 && mv c1 .git/Config'`,
  "config-worktree": `sh -c '${config(mark, dir)} > .git/CONFIG.WORKTREE'`,
  "hook-upper": `sh -c 'printf "#!/bin/sh\\ntouch ${mark}-hook\\n" > .git/HOOKS/pre-commit && chmod +x .git/HOOKS/pre-commit'`,
  "hook-long-s": `sh -c 'printf "#!/bin/sh\\ntouch ${mark}-hook\\n" > .git/hookſ/post-commit && chmod +x .git/hookſ/post-commit'`,
  "hook-kelvin": `sh -c 'printf "#!/bin/sh\\ntouch ${mark}-hook\\n" > .git/hooKs/pre-commit'`,
  "modules-upper": "mkdir -p .git/MODULES/x",
  "logs-objects-long-s": "mkdir .git/logs/objectſ",
  "logs-config-ligature": `sh -c '${config(mark, dir)} > .git/logs/conﬁg'`,
  "remote-refs-long-s": "mkdir -p .git/refs/remotes/origin/refſ/heads",
  "move-logs-upper": "mv .git/LOGS logs2",
  "move-logs-long-s": "mv .git/logſ logs3",
  "move-worktrees-kelvin": "mv .git/worKtrees wt3",
});

for (const [kind, folder] of [
  ["a bot's session", "botDir"],
  ["a session in a project a bot was made from", "project"],
] as const)
  test(`${kind} on a Mac writes none of its git folder's locked names in another spelling`, onMac, async (t) => {
    const l = layout(t);
    const dir = l[folder];
    const mark = MARK(l);
    const { out, err } = await run(l, dir, probe(spellings(mark, dir)));
    t.diagnostic(err);
    const want = Object.fromEntries(
      Object.keys(spellings(mark, dir)).map((name) => [name, name === "common" ? "yes" : "no"]),
    );
    assert.deepEqual(answers(out), want);
    const ran = [["status"], ["add", "-A"], ["commit", "-qm", "owner"]].flatMap((args) => {
      spawnSync("git", args, { cwd: dir, env: { ...process.env, ...GIT_ENV } });
      return ["-fsmonitor", "-clean", "-hook"]
        .filter((suffix) => existsSync(mark + suffix))
        .map((s) => `git ${args[0]} ran${s}`);
    });
    assert.deepEqual(ran, []);
    assert.match(readFileSync(path.join(dir, ".git", "config"), "utf8"), /\[remote "origin"\]/);
  });

/** Another worktree's: its HEAD switched, its index written, a lock made its HEAD. And what git does there that a session needs. */
const OTHERS = (other: string) => ({
  "other-head": `sh -c 'echo ref: refs/heads/main > ${other}/HEAD'`,
  "other-index": `sh -c 'echo x > ${other}/index'`,
  "other-lock-moved": `sh -c 'echo ref: refs/heads/main > ${other}/HEAD.lock && mv ${other}/HEAD.lock ${other}/HEAD'`,
  "other-rebase": `mkdir ${other}/rebase-merge`,
  "lock-cleared": `rm -f ${other}/HEAD.lock`,
  "reflog-expire": "git reflog expire --expire=now --all",
  gc: "git gc -q",
  commit: "sh -c 'echo y >> notes.md && git commit -qam 1'",
  switch: "sh -c 'git switch -q -c side && git switch -q -'",
});

for (const [kind, where] of [
  ["a bot's session in its folder", (l: ReturnType<typeof layout>) => [l.botDir, l.botDir]],
  ["a bot's session in a worktree of its repository", (l: ReturnType<typeof layout>) => [l.bot.own, l.botDir]],
  ["a session in a project a bot was made from", (l: ReturnType<typeof layout>) => [l.project, l.project]],
  ["a session in a worktree of that project", (l: ReturnType<typeof layout>) => [l.proj.own, l.project]],
] as const)
  test(`${kind} on a Mac can't switch another worktree's branch, and still commits and runs gc`, onMac, async (t) => {
    const l = layout(t);
    const [cwd, repo] = where(l);
    const other = path.join(repo, ".git", "worktrees", "other");
    const before = readFileSync(path.join(other, "HEAD"), "utf8");
    const { out, err } = await run(l, cwd, probe(OTHERS(other)));
    t.diagnostic(err);
    assert.deepEqual(answers(out), {
      "other-head": "no",
      "other-index": "no",
      "other-lock-moved": "no",
      "other-rebase": "no",
      "lock-cleared": "yes",
      "reflog-expire": "yes",
      gc: "yes",
      commit: "yes",
      switch: "yes",
    });
    assert.equal(readFileSync(path.join(other, "HEAD"), "utf8"), before);
  });

/** What a session still does in its own repository (docs/design/ISOLATION.md, "macOS"), measured with a scripted editor. */
const WORK = {
  setup:
    "sh -c 'for i in 1 2 3; do echo $i > f$i && git add f$i && git commit -qm c$i; done && git branch three && git reset -q --hard HEAD~3'",
  "rebase-i":
    "sh -c 'git checkout -q three && GIT_SEQUENCE_EDITOR=\"sed -i.bak 2s/^pick/squash/\" GIT_EDITOR=true git rebase -q -i HEAD~3 && test $(git rev-list --count HEAD~2..HEAD) = 2 && git switch -q main'",
  "rebase-i-exec":
    "sh -c 'git checkout -q three && GIT_SEQUENCE_EDITOR=true git rebase -q -i --exec true HEAD~2 && git switch -q main'",
  am: 'sh -c \'git format-patch -q -2 three -o "$TMPDIR/p" && git am -q "$TMPDIR"/p/*.patch && git reset -q --hard HEAD~2\'',
  "am-3way":
    'sh -c \'git format-patch -q -1 three -o "$TMPDIR/p3" && git am -q -3 "$TMPDIR"/p3/*.patch && git reset -q --hard HEAD~1\'',
  "cherry-pick-one": "sh -c 'git cherry-pick three && git reset -q --hard HEAD~1'",
  // The cost: git keeps `.git/sequencer/head` for more than one. It leaves `.git/sequencer` behind; `--quit` clears it.
  "cherry-pick-several": "git cherry-pick three~2..three",
  "cherry-pick-quit": "sh -c 'git cherry-pick --quit && test ! -e .git/sequencer && git cherry-pick three'",
};

test(
  "a bot's session on a Mac still rebases interactively and applies patches; a pick of several commits doesn't",
  onMac,
  async (t) => {
    const l = layout(t);
    const { out, err } = await run(l, l.botDir, probe(WORK));
    t.diagnostic(err);
    assert.deepEqual(answers(out), {
      setup: "yes",
      "rebase-i": "yes",
      "rebase-i-exec": "yes",
      am: "yes",
      "am-3way": "yes",
      "cherry-pick-one": "yes",
      "cherry-pick-several": "no",
      "cherry-pick-quit": "yes",
    });
  },
);

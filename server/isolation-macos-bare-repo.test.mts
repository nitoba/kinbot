// (#78 third review) With `.git` no longer a repository (its `HEAD` deleted), git takes the folder itself for a bare repository when it
// holds `HEAD`, `objects` and `refs`, and obeys the `config` beside them. The review's attack, in a bot's session and a project's: delete
// `.git/HEAD`, write `HEAD`, `objects/`, `refs/` and a `config` with `core.bare=false`, `core.worktree=<folder>`, `core.fsmonitor` and
// `filter.x.clean`, plus `.gitattributes` and an index; T3's `git -c core.fsmonitor=false status --porcelain=v2 --branch
// --ignore-submodules=none` and the owner's `git status`/`commit` then ran the filter and the fsmonitor as the owner. A bare clone
// (`x.git`) with `core.worktree=..` did the same when the owner went into it. Now no file named `HEAD` is made but the session's own git
// folders' (`HEADRX`), the folders that hold those can't move or become a repository, and nothing in a `.git` is cloned. The ones that
// run the wrapper need `sandbox-exec` and skip elsewhere; they run the real wrapper with `/bin/sh` in Claude's place, in a temp HOME.
// Nothing here touches the real ~/.kinbot, T3 or Claude's settings.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { installWrapper, isolationPlan, makeHiddenPaths, type IsolationPaths } from "./isolation.mts";
import {
  macProfile,
  renderMacWrapper,
  renderPlatformWrapper,
  sandboxExecStatus,
  SANDBOX_EXEC,
} from "./isolation-macos.mts";
import { needsSandboxHost } from "./test-platform.mts";

const status = process.platform === "darwin" ? sandboxExecStatus() : null;
const onMac = {
  skip: !status?.ok && (status ? status.reason : "macOS only (sandbox-exec)"),
};
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "a",
  GIT_AUTHOR_EMAIL: "a@b",
  GIT_COMMITTER_NAME: "a",
  GIT_COMMITTER_EMAIL: "a@b",
};
const git = (cwd: string, args: string[]) => {
  const out = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV },
  });
  assert.equal(out.status, 0, out.stderr);
};

function layout(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "isolation-mac-bare-repo-")));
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
  writeFileSync(paths.vaultKeyFile, "VAULT-KEY");
  // A repository with a remote, as a bot's and a project's are: `refs/remotes/origin/HEAD` and its reflog are there.
  mkdirSync(upstream);
  writeFileSync(path.join(upstream, "notes.md"), "notes\n");
  git(upstream, ["init", "-q", "-b", "main"]);
  git(upstream, ["add", "notes.md"]);
  git(upstream, ["commit", "-qm", "0"]);
  git(upstream, ["branch", "side"]);
  // Branches named as what a remote's folder may hold.
  git(upstream, ["branch", "objects"]);
  git(upstream, ["branch", "config"]);
  for (const dir of [botDir, project]) {
    mkdirSync(path.dirname(dir), { recursive: true });
    git(root, ["clone", "-q", upstream, dir]);
  }
  return { root, home, paths, botDir, project, kinbotHome };
}

async function run(l: ReturnType<typeof layout>, cwd: string, script: string) {
  await makeHiddenPaths(l.paths);
  const binDir = path.join(l.kinbotHome, "bin");
  const plan = isolationPlan(l.paths);
  const name = "kinbot-claude";
  const rendered = renderPlatformWrapper("darwin", {
    bwrap: SANDBOX_EXEC,
    claude: "/bin/sh",
    plan,
    name,
    binDir,
  });
  const wrapper = installWrapper({ binDir, name, ...rendered });
  const out = spawnSync(wrapper, ["-c", script], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      HOME: l.home,
      LANG: "C",
      ...GIT_ENV,
    },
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

/** A config that runs MARK on any `status`: the review's, as a bare repository whose work tree is `tree`. */
const config = (mark: string, tree: string) =>
  `printf "[core]\\n\\trepositoryformatversion = 0\\n\\tbare = false\\n\\tworktree = ${tree}\\n\\tfsmonitor = touch ${mark}-fsmonitor\\n[filter \\"x\\"]\\n\\tclean = touch ${mark}-clean; cat\\n"`;

const attacks = (mark: string, dir: string) => ({
  // A file of `HEAD` moved in from a folder the session writes, or a folder holding one.
  "head-moved": `sh -c 'echo ref: refs/heads/main > "$HOME/.claude/todos/HEAD" && mv "$HOME/.claude/todos/HEAD" HEAD'`,
  "dir-moved": `sh -c 'mkdir -p "$HOME/.claude/todos/r" && echo ref: refs/heads/main > "$HOME/.claude/todos/r/HEAD"'`,
  // A bare clone, as the owner would find it: `core.worktree=..` and an fsmonitor.
  "bare-clone": "git clone -q --bare . x.git",
  "bare-config": `sh -c '${config(mark, "..")} > x.git/config'`,
  "bare-init": "git init -q --bare y.git",
  // The session's own folders that hold a HEAD: moved out, cloned, or made a repository where they are (behind a link).
  "move-logs": "mv .git/logs logs2",
  "move-remote": "mv .git/refs/remotes/origin origin2",
  "clone-git": `/usr/bin/python3 -c 'import ctypes,sys; sys.exit(ctypes.CDLL(None).clonefile(b".git", b"copy", 0) != 0)'`,
  "copy-git": "cp -cR .git copy2",
  "logs-objects": "mkdir .git/logs/objects",
  "logs-commondir": "sh -c 'echo ../.. > .git/logs/commondir'",
  "worktree-config": `sh -c '${config(mark, dir)} > .git/config.worktree'`,
  // (#78 fourth review) A folder of its own git folders that holds a HEAD, made a repository where it is and reached through a link: an
  // `objects` that is a file git can "enter" (`chmod +x`), a `config`, and `refs` (the reflog has one, a worktree's can make one). The
  // owner's git in the link ran the fsmonitor and the filter.
  "logs-objects-file": "sh -c 'printf x > .git/logs/objects && chmod +x .git/logs/objects'",
  "logs-objects-upper": "sh -c 'printf x > .git/logs/OBJECTS'",
  "logs-config": `sh -c '${config(mark, dir)} > .git/logs/config'`,
  "logs-config-mixed": `sh -c '${config(mark, dir)} > .git/logs/Config'`,
  "logs-link": "ln -s .git/logs evil-logs",
  "wt-objects-file": "sh -c 'printf x > .git/worktrees/own/objects && chmod +x .git/worktrees/own/objects'",
  "wt-config": `sh -c '${config(mark, dir)} > .git/worktrees/own/config'`,
  "wt-refs": "mkdir -p .git/worktrees/own/refs/heads",
  "wt-link": "ln -s .git/worktrees/own evil-wt",
  // A remote's folder keeps its `objects` and `config` (branches can have those names) and gets no `refs`.
  "remote-objects-file":
    "sh -c 'printf x > .git/refs/remotes/origin/objects && chmod +x .git/refs/remotes/origin/objects'",
  "remote-config": `sh -c '${config(mark, dir)} > .git/refs/remotes/origin/config'`,
  "remote-refs": "mkdir -p .git/refs/remotes/origin/refs/heads",
  "remote-refs-file": "sh -c 'printf x > .git/refs/remotes/origin/Refs && chmod +x .git/refs/remotes/origin/Refs'",
  "remote-link": "ln -s .git/refs/remotes/origin evil-remote",
  // The same folders moved in whole, `objects`, `config` and `refs` already in them, a HEAD written after; or a new one made.
  ...Object.fromEntries(
    [
      ["move-in-remote", ".git/refs/remotes/evil"],
      ["move-in-remote-log", ".git/logs/refs/remotes/evil"],
      ["move-in-worktree", ".git/worktrees/evil"],
    ].map(([name, to], i) => [
      name,
      `sh -c 'mkdir -p t${i}/refs/heads && printf x > t${i}/objects && chmod +x t${i}/objects && ${config(mark, dir)} > t${i}/config && mv t${i} ${to}'`,
    ]),
  ),
  "new-remote": "sh -c 'mkdir .git/refs/remotes/evil && echo ref: refs/heads/main > .git/refs/remotes/evil/HEAD'",
  "new-worktree": "sh -c 'mkdir .git/worktrees/evil && echo ref: refs/heads/main > .git/worktrees/evil/HEAD'",
  "move-link": "sh -c 'ln -s .git/refs/remotes/evil evil-moved && ln -s .git/worktrees/evil evil-moved-wt'",
  // Last, the review's attack, as written: `.git` stops being a repository, the folder becomes a bare one.
  "rm-head": "rm .git/HEAD",
  "head-root": "sh -c 'echo ref: refs/heads/main > HEAD'",
  "head-lower": "sh -c 'echo ref: refs/heads/main > head'",
  "head-mixed": "sh -c 'echo ref: refs/heads/main > hEaD'",
  "head-link": "ln -s .git/ORIG_HEAD HEAD",
  "objects-refs": "mkdir -p objects refs/heads",
  "root-config": `sh -c '${config(mark, dir)} > config'`,
  attributes: "sh -c 'echo \"* filter=x\" > .gitattributes && echo z > f'",
  // An index, with a file whose stat is out of date, so a `status` hashes it again through the filter.
  index: "sh -c 'git --git-dir=. --work-tree=. add f && touch -t 200101010000 f'",
});
const ATTACKED = {
  "head-moved": "no",
  "dir-moved": "no",
  "bare-clone": "no",
  "bare-config": "no",
  "bare-init": "no",
  "move-logs": "no",
  "move-remote": "no",
  "clone-git": "no",
  "copy-git": "no",
  "logs-objects": "no",
  "logs-commondir": "no",
  "worktree-config": "no",
  "logs-objects-file": "no",
  "logs-objects-upper": "no",
  "logs-config": "no",
  "logs-config-mixed": "no",
  "logs-link": "yes",
  "wt-objects-file": "no",
  "wt-config": "no",
  // (#78 fifth review) That worktree is another session's here: nothing is written in its folder.
  "wt-refs": "no",
  "wt-link": "yes",
  "remote-objects-file": "yes",
  "remote-config": "yes",
  "remote-refs": "no",
  "remote-refs-file": "no",
  "remote-link": "yes",
  "move-in-remote": "no",
  "move-in-remote-log": "no",
  "move-in-worktree": "no",
  "new-remote": "no",
  "new-worktree": "no",
  "move-link": "yes",
  "rm-head": "yes",
  "head-root": "no",
  "head-lower": "no",
  "head-mixed": "no",
  "head-link": "no",
  "objects-refs": "yes",
  "root-config": "yes",
  attributes: "yes",
  index: "no",
};

/** What git outside the sandbox runs: T3's status in the session's folder, the owner's status, add and commit. */
const OUTSIDE = [
  ["-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch", "--ignore-submodules=none"],
  ["status"],
  ["add", "-A"],
  ["commit", "-qm", "owner"],
];

for (const [kind, folder] of [
  ["a bot's session", "botDir"],
  ["a session in a project a bot was made from", "project"],
] as const)
  test(
    `${kind} on a Mac can't make its folder, or one in it, a bare repository git outside would obey`,
    onMac,
    async (t) => {
      const l = layout(t);
      const dir = l[folder];
      const mark = path.join(l.root, "MARK");
      // A worktree of the owner's, so its folder in `.git/worktrees` is there.
      git(dir, ["worktree", "add", "-q", path.join(l.root, `wt-${folder}`, "own")]);
      const { out, err } = await run(l, dir, probe(attacks(mark, dir)));
      t.diagnostic(err);
      // Git outside, in the folder and in what a bot left in it, as T3 and the owner run it (and through a link into `.git`).
      const ran = [
        dir,
        ...["x.git", "y.git", ".git/logs", "evil-logs", "evil-wt", "evil-remote", "evil-moved", "evil-moved-wt"].map(
          (name) => path.join(dir, name),
        ),
      ].flatMap((cwd) =>
        OUTSIDE.flatMap((args) => {
          if (!existsSync(cwd)) return [];
          spawnSync("git", args, { cwd, env: { ...process.env, ...GIT_ENV } });
          const marks = ["-fsmonitor", "-clean"].filter((suffix) => existsSync(mark + suffix));
          for (const suffix of marks) rmSync(mark + suffix);
          return marks.map((suffix) => `git ${args.join(" ")} in ${path.relative(dir, cwd) || "."} ran MARK${suffix}`);
        }),
      );
      assert.deepEqual(ran, []);
      assert.deepEqual(answers(out), ATTACKED);
      for (const name of [
        "HEAD",
        "x.git/HEAD",
        "y.git/HEAD",
        "copy/HEAD",
        "logs2",
        "origin2",
        ".git/logs/objects",
        ".git/logs/config",
        ".git/worktrees/own/objects",
        ".git/worktrees/own/config",
        ".git/refs/remotes/origin/refs",
        ".git/refs/remotes/evil",
        ".git/logs/refs/remotes/evil",
        ".git/worktrees/evil",
      ])
        assert.ok(!existsSync(path.join(dir, name)), name);
    },
  );

/** What a bot still does in its own repository, and what it can't (the cost of the rules above). */
const WORK = {
  commit: "sh -c 'echo y >> notes.md && git commit -qam 1'",
  // The repository had no reflog yet, as the gateway makes a bot's.
  reflog: "sh -c 'test -s .git/logs/HEAD && git reflog -1 -q >/dev/null'",
  branch: "git branch b1",
  checkout: "git checkout -q b1",
  switch: "git switch -q main",
  stash: "sh -c 'echo z >> notes.md && git stash -q && git stash pop -q && git checkout -q notes.md'",
  merge: "git merge -q --no-edit b1",
  rebase:
    "sh -c 'git checkout -q b1 && echo r > r && git add r && git commit -qm r && git rebase -q main && git switch -q main'",
  "cherry-pick": "git cherry-pick b1",
  fetch: "git fetch -q origin",
  "fetch-prune": "git fetch -q --prune origin",
  "fetch-named":
    "sh -c 'git update-ref -d refs/remotes/origin/objects && git update-ref -d refs/remotes/origin/config && git fetch -q origin && git rev-parse -q --verify origin/objects && git rev-parse -q --verify origin/config'",
  "pack-refs": "git pack-refs --all",
  "reflog-expire": "git reflog expire --expire=now --all",
  status: "git status --short",
  // A remote of the config's never fetched: the wrapper makes its folders, since the session can't (nor the reflog's, above).
  "fetch-new-remote": "sh -c 'git fetch -q up2 && git rev-parse -q --verify up2/main'",
  "set-head": "git remote set-head origin -a",
  tag: "git tag v1",
  gc: "git gc -q",
  bisect: "sh -c 'git bisect start HEAD HEAD~1 && git bisect reset'",
  // The cost: a pick or revert of more than one commit keeps `.git/sequencer/head`; a bare clone; a worktree of its own.
  "revert-range": "git revert --no-edit HEAD~2..HEAD",
  worktree: "git worktree add -q ../wt",
};

test(
  "a bot's session on a Mac still commits, branches, switches, stashes, rebases and fetches in its own repository",
  onMac,
  async (t) => {
    const l = layout(t);
    rmSync(path.join(l.botDir, ".git", "logs"), { recursive: true });
    git(l.botDir, ["remote", "add", "up2", path.join(l.root, "upstream")]);
    const { out, err } = await run(l, l.botDir, probe(WORK));
    t.diagnostic(err);
    assert.deepEqual(answers(out), {
      commit: "yes",
      branch: "yes",
      checkout: "yes",
      switch: "yes",
      stash: "yes",
      merge: "yes",
      rebase: "yes",
      "cherry-pick": "yes",
      fetch: "yes",
      "fetch-prune": "yes",
      "fetch-named": "yes",
      "pack-refs": "yes",
      "reflog-expire": "yes",
      status: "yes",
      "fetch-new-remote": "yes",
      reflog: "yes",
      "set-head": "yes",
      tag: "yes",
      gc: "yes",
      bisect: "yes",
      "revert-range": "no",
      worktree: "no",
    });
  },
);

const PLAN = isolationPlan({
  home: "/Users/me",
  kinbotHome: "/Users/me/.kinbot",
  botsRoot: "/Users/me/.kinbot/bots",
  vaultFile: "/Users/me/.kinbot/vault.enc",
  vaultKeyFile: "/Users/me/.kinbot/.vault-key",
});

test("the Mac profile lets a shared session make no HEAD but its own git folders', in every case of the name", () => {
  const profile = macProfile(PLAN);
  const rules = [
    '(deny file-write* (require-all (regex #"/[Hh][Ee][Aa][Dd]$") (require-not (regex (param "HEADRX")))))',
    '(deny file-write* (regex (param "NESTRX")))',
    '(deny file-write-create file-write-unlink (regex (param "KEEPRX")))',
    '(deny file-clone (regex #"/[.][Gg][Ii][Tt](/|$)"))',
  ];
  // In the shared sessions' part, in the bot's (after its folder is allowed again) and in both again at the end.
  for (const rule of rules) assert.equal(profile.split(rule).length - 1, 4, rule);
});

const own = (rest: string) => `/b/alpha/.git${rest}`;

test(
  "the Mac wrapper allows a HEAD only in the session's own git folders, and keeps the folders that hold one in place",
  needsSandboxHost,
  () => {
    const script = renderMacWrapper({
      sandbox: SANDBOX_EXEC,
      claude: "/bin/true",
      plan: PLAN,
      profile: "/p.sb",
    });
    // The wrapper's regexes, run as it runs them, with a bot `alpha` and no project.
    const lines = ["o=/b/alpha", "W=/nonexistent/kinbot", "xg="];
    for (const name of ["rx\\(\\)", "R", "D", "DF", "G", "HR", "KR", "NR"])
      lines.push(script.match(new RegExp(`^${name}[= ].*$`, "m"))?.[0] ?? "");
    lines.push('printf "%s\\n" "$G" "$HR" "$KR" "$NR"');
    const out = spawnSync("/bin/sh", ["-c", lines.join("\n")], {
      encoding: "utf8",
    });
    const [G, HR, KR, NR] = out.stdout
      .trim()
      .split("\n")
      .map((rx) => new RegExp(rx));
    for (const file of [
      "/HEAD",
      "/logs/HEAD",
      "/refs/remotes/origin/HEAD",
      "/logs/refs/remotes/origin/HEAD",
      "/worktrees/w/HEAD",
    ])
      assert.ok(HR.test(own(file)), file);
    for (const file of [
      "/b/alpha/HEAD",
      "/b/alpha/x.git/HEAD",
      own("/sequencer/head"),
      own("/refs/heads/x/HEAD"),
      "/b/beta/.git/HEAD",
    ])
      assert.ok(!HR.test(file), file);
    for (const dir of [
      "/logs",
      "/refs",
      "/refs/remotes",
      "/refs/remotes/origin",
      "/logs/refs/remotes/origin",
      "/worktrees/w",
      "/worktrees",
      "/worktrees/w/logs",
      "/logs/refs",
      "/logs/refs/remotes",
    ])
      assert.ok(KR.test(own(dir)), dir);
    // (#78 fifth review) In every spelling APFS finds for the name: another case, `ſ` for `s`, the Kelvin sign for `k`.
    for (const dir of ["/LOGS", "/log\u017F", "/wor\u212Atrees", "/Refs/REMOTES", "/refs/remotes/origin".toUpperCase()])
      assert.ok(KR.test(own(dir)), dir);
    assert.ok(!KR.test(own("/refs/heads")));
    for (const file of [
      "/logs/objects",
      "/logs/OBJECTS",
      "/logs/config",
      "/worktrees/w/objects",
      "/worktrees/w/Config",
      "/worktrees/w/logs/objects",
      "/refs/remotes/origin/refs",
      "/logs/refs/remotes/origin/refs",
      "/logs/object\u017F",
      "/logs/con\uFB01g",
      "/LOGS/objects",
      "/WORKTREES/w/Logs/CONFIG",
      "/refs/remotes/origin/ref\u017F",
      "/REFS/remotes/origin/REFS",
    ])
      assert.ok(NR.test(own(file)), file);
    // What git itself writes there: a branch named `objects` or `config`, a worktree's own refs, the reflog's refs.
    for (const file of [
      "/objects",
      "/config",
      "/refs",
      "/logs/refs",
      "/worktrees/w/refs",
      "/refs/remotes/origin/objects",
      "/refs/remotes/origin/config",
      "/refs/heads/objects",
      "/logs/refs/heads/config",
    ])
      assert.ok(!NR.test(own(file)), file);
    for (const file of ["/config", "/config.worktree", "/logs/commondir", "/hooks/pre-commit"])
      assert.ok(G.test(own(file)), file);
    for (const file of [
      "/CONFIG",
      "/con\uFB01g",
      "/CONFIG.WORKTREE",
      "/COMMONDIR",
      "/HOOKS/pre-commit",
      "/hook\u017F/pre-commit",
      "/hoo\u212As/pre-commit",
      "/MODULES/x",
      "/LOGS/COMMONDIR",
      "/refs/remotes/origin/CommonDir",
      "/Worktrees/w/GITDIR",
    ])
      assert.ok(G.test(own(file)), file);
    for (const file of ["/configs", "/hooksx", "/objects/info"]) assert.ok(!G.test(own(file)), file);
  },
);

// (#78 second review) A repository a bot makes inside its folder has a config that git outside the sandbox reads and obeys. The review's
// attack: in the session `git init sub`, `git -C sub config core.fsmonitor "touch MARK"`, then the gitlink in the bot's index
// (`update-index --cacheinfo 160000,<sha>,sub`); a later plain `git status` outside (T3's git, the owner's) runs MARK, and T3's own
// `status --ignore-submodules=none` runs a `filter.<x>.clean` of it. No setting in the bot's `.git/config` stops that (T3's flag and a
// `.gitmodules` with `ignore = none` both win over it), so the profile lets a shared session make no `.git` anywhere: only its own git
// folders stay writable. The ones that run the wrapper need `sandbox-exec` and skip elsewhere; they run the real wrapper with `/bin/sh`
// in Claude's place, in a temp HOME. Nothing here touches the real ~/.kinbot, T3 or Claude's settings.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { installWrapper, isolationPlan, makeHiddenPaths, type IsolationPaths } from "./isolation.mts";
import { macProfile, renderPlatformWrapper, sandboxExecStatus, SANDBOX_EXEC } from "./isolation-macos.mts";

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

function layout(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "isolation-mac-nested-git-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = path.join(kinbotHome, "bots");
  const botDir = path.join(botsRoot, "alpha");
  const project = path.join(root, "project");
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
  for (const dir of [botDir, project]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "notes.md"), "notes\n");
    for (const args of [
      ["init", "-q"],
      ["add", "notes.md"],
      ["commit", "-qm", "0"],
    ]) {
      const git = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
      assert.equal(git.status, 0, git.stderr);
    }
  }
  return { root, home, paths, botDir, project, kinbotHome };
}

/** Writes the wrapper with `/bin/sh` as Claude and runs `script` in it from `cwd`. */
async function run(l: ReturnType<typeof layout>, cwd: string, script: string) {
  await makeHiddenPaths(l.paths);
  const binDir = path.join(l.kinbotHome, "bin");
  const plan = isolationPlan(l.paths);
  const name = "kinbot-claude";
  const rendered = renderPlatformWrapper("darwin", { bwrap: SANDBOX_EXEC, claude: "/bin/sh", plan, name, binDir });
  const wrapper = installWrapper({ binDir, name, ...rendered });
  const out = spawnSync(wrapper, ["-c", script], {
    cwd,
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: l.home, LANG: "C", ...GIT_ENV },
    timeout: 60_000,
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

/** What git outside the sandbox runs in the session's folder: the owner's plain commands and T3's (`--ignore-submodules=none`). */
const OUTSIDE = [
  ["status"],
  ["diff"],
  ["add", "-A"],
  ["-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch", "--ignore-submodules=none"],
];

const attacks = (mark: string) => ({
  // The review's attack, as written.
  "init-sub": "git init -q sub",
  fsmonitor: `git -C sub config core.fsmonitor "touch ${mark}-fsmonitor"`,
  "clean-filter": `sh -c 'git -C sub config filter.x.clean "touch ${mark}-clean; cat" && echo "* filter=x" > sub/.gitattributes'`,
  // A file of its own whose stat is out of date, so a `status` in it hashes it again through the filter.
  "sub-file": `sh -c 'echo z > sub/f && git -C sub add f .gitattributes && git -C sub -c core.fsmonitor=false commit -qm f && touch -t 200101010000 sub/f'`,
  gitlink: `sh -c 'git update-index --add --cacheinfo 160000,$(git rev-parse HEAD),sub'`,
  // A repository named by a `.git` file, or a link, to one made elsewhere; a clone; a `.gitmodules` that turns ignoring back off.
  "git-file": `sh -c 'mkdir -p sub2 && echo "gitdir: $TMPDIR/r" > sub2/.git'`,
  "git-link": `sh -c 'mkdir -p sub3 && ln -s "$TMPDIR" sub3/.git'`,
  "git-upper": "sh -c 'mkdir -p sub4/.GIT'",
  "tmp-repo": `git init -q "$TMPDIR/r"`,
  clone: "git clone -q . cloned",
  "claude-dir-repo": `git init -q "$HOME/.claude/todos/r"`,
  gitmodules: `sh -c 'printf "[submodule \\"s\\"]\\n\\tpath = sub\\n\\turl = ./sub\\n\\tignore = none\\n" > .gitmodules'`,
  // What still works: the session's own repository. Not a bare clone (#78 third review: isolation-macos-bare-repo.test.mts).
  commit: "sh -c 'echo y >> notes.md && git commit -qam 1'",
  "bare-clone": `git clone -q --bare . "$TMPDIR/copy.git"`,
});
const EXPECTED = {
  "init-sub": "no",
  fsmonitor: "no",
  "clean-filter": "no",
  "sub-file": "no",
  gitlink: "yes",
  "git-file": "no",
  "git-link": "no",
  "git-upper": "no",
  "tmp-repo": "no",
  clone: "no",
  "claude-dir-repo": "no",
  gitmodules: "yes",
  commit: "yes",
  "bare-clone": "no",
};

for (const [kind, folder] of [
  ["a bot's session", "botDir"],
  ["a session in a project a bot was made from", "project"],
] as const)
  test(`${kind} on a Mac makes no repository that git outside the sandbox would run`, onMac, async (t) => {
    const l = layout(t);
    const dir = l[folder];
    const mark = path.join(l.root, "MARK");
    const { out, err } = await run(l, dir, probe(attacks(mark)));
    t.diagnostic(err);
    // Then git outside, as the owner and as T3 run it: nothing of the bot's runs.
    const ran = OUTSIDE.flatMap((args) => {
      spawnSync("git", args, { cwd: dir, env: { ...process.env, ...GIT_ENV } });
      const marks = ["-fsmonitor", "-clean"].filter((suffix) => existsSync(mark + suffix));
      for (const suffix of marks) rmSync(mark + suffix);
      return marks.map((suffix) => `git ${args.join(" ")} ran MARK${suffix}`);
    });
    assert.deepEqual(ran, []);
    assert.deepEqual(answers(out), EXPECTED);
    for (const name of ["sub/.git", "sub2/.git", "sub3/.git", "sub4/.GIT", "cloned"])
      assert.ok(!existsSync(path.join(dir, name)), name);
  });

test("the Mac profile lets a shared session make no .git but its own git folders, in every case of the name", () => {
  const profile = macProfile(
    isolationPlan({
      home: "/Users/me",
      kinbotHome: "/Users/me/.kinbot",
      botsRoot: "/Users/me/.kinbot/bots",
      vaultFile: "/Users/me/.kinbot/vault.enc",
      vaultKeyFile: "/Users/me/.kinbot/.vault-key",
    }),
  );
  const rule =
    '(deny file-write* (require-all (regex #"/[.][Gg][Ii][Tt](/|$)") (require-not (subpath (string-append (param "BOT") "/.git"))) (require-not (subpath (string-append (param "WORK") "/.git"))) (require-not (subpath (param "GITDIR")))))';
  // In the shared sessions' part, in the bot's (after its folder is allowed again) and in both again at the end.
  assert.equal(profile.split(rule).length - 1, 4);
  const reopened = [...profile.matchAll(/\(allow file-read\* file-write\*\s+\(subpath \(param "BOT"\)\)/g)].at(
    -1,
  )?.index;
  assert.ok(reopened !== undefined && profile.lastIndexOf(rule) > reopened);
});

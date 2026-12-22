// (#78 review) What the security review of the macOS profile found, each tried as a hostile bot would. The ones that run the wrapper need
// `sandbox-exec` and skip elsewhere; they run the real wrapper with `/bin/sh` in Claude's place, in a temp HOME laid out like a Kinbot
// install. Nothing here touches the real ~/.kinbot, T3 or Claude's settings.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  installWrapper,
  isolationPlan,
  makeHiddenPaths,
  writeBotWorktrees,
  type IsolationPaths,
} from "./isolation.mts";
import { appKeysDir } from "./app-keys.mts";
import {
  MAC_AUTOSTART,
  macHelperProfile,
  macProfile,
  renderMacWrapper,
  renderPlatformWrapper,
  sandboxExecStatus,
  SANDBOX_EXEC,
} from "./isolation-macos.mts";
import { needsSandboxHost } from "./test-platform.mts";

const status = process.platform === "darwin" ? sandboxExecStatus() : null;
const onMac = { skip: !status?.ok && (status ? status.reason : "macOS only (sandbox-exec)") };

/** A temp HOME laid out like a Kinbot install on a Mac: a bot `alpha`, a project a bot was made from, and the home folder as one too. */
function layout(t: TestContext, { homeProject = false } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "isolation-mac-review-")));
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
    adoptedProjects: homeProject ? [project, home] : [project],
  };
  const files: Record<string, string> = {
    [paths.vaultKeyFile]: "VAULT-KEY-55",
    [path.join(kinbotHome, "t3-token")]: "T3-TOKEN-55",
    [path.join(appKeysDir(home, kinbotHome), "session-secret")]: "SESSION-55",
    [path.join(botsRoot, ".botapp", "settings.json")]: "{}",
    [path.join(home, ".config", "app.toml")]: "a = 1\n",
    [path.join(home, ".zshrc")]: "# rc\n",
    [path.join(home, "Library", "Preferences", "com.example.plist")]: "PLIST",
  };
  for (const dir of [botDir, project]) {
    files[path.join(dir, "notes.md")] = "notes";
    files[path.join(dir, ".claude", "settings.local.json")] = '{"hardening":1}';
    files[path.join(dir, ".codex", "config.toml")] = "bearer = 'OWN'\n";
    files[path.join(dir, ".pi", "mcp.json")] = '{"bearer":"OWN"}';
  }
  for (const dir of isolationPlan(paths).required) mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  for (const dir of [botDir, project]) {
    const git = spawnSync("git", ["init", "-q", dir], { encoding: "utf8" });
    assert.equal(git.status, 0, git.stderr);
    spawnSync("git", [
      "-C",
      dir,
      "-c",
      "user.name=a",
      "-c",
      "user.email=a@b",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "0",
    ]);
  }
  return { root, home, paths, botDir, project, kinbotHome, botsRoot };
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
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: l.home, LANG: "C" },
    timeout: 60_000,
  });
  return { out: out.stdout, err: out.stderr, code: out.status, wrapper };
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

// --- 1. `.bot/tmp` swapped for a link while sessions start ---------------------------------------------------------------------------

test(
  "the Mac wrapper resolves no folder a bot can swap into its profile, and makes its folders inside a sandbox",
  needsSandboxHost,
  () => {
    const plan = isolationPlan({
      home: "/Users/me",
      kinbotHome: "/Users/me/.kinbot",
      botsRoot: "/Users/me/.kinbot/bots",
      vaultFile: "/Users/me/.kinbot/vault.enc",
      vaultKeyFile: "/Users/me/.kinbot/.vault-key",
      adoptedProjects: ["/Users/me/code/app"],
    });
    const script = renderMacWrapper({ sandbox: SANDBOX_EXEC, claude: "/bin/claude", plan, profile: "/p.sb" });
    assert.doesNotMatch(script, /readlink -f -- "\$tb/);
    assert.match(script, /T=\$tb\/tmp;/);
    assert.match(
      script,
      /"\$SANDBOX" -p '[^']*\(allow file-write\* \(subpath \(param "DIR"\)\)\)' -D DIR="\$td" \/bin\/mkdir/,
    );
    // The project is the path as written, and one that has become a link stops the session.
    assert.match(
      script,
      /p='\/Users\/me\/code\/app'; r=\$\(readlink -f -- "\$p"\) && \[ "\$r" != "\$p" \] && case "\$w\/" in "\$r"\/\*\) fail/,
    );
  },
);

test(
  "a .bot or .bot/tmp swapped for a link to the home folder while sessions start never makes the home folder writable",
  { ...onMac, timeout: 180_000 },
  async (t) => {
    const l = layout(t);
    const target = path.join(l.home, "Library", "LaunchAgents");
    mkdirSync(target, { recursive: true });
    await run(l, l.botDir, "true");
    const tb = path.join(l.botDir, ".bot");
    // The bot's own process, swapping as fast as it can: `.bot/tmp` and `.bot` itself, between a folder and a link to the target.
    const swapper = spawn(
      "/bin/sh",
      [
        "-c",
        `while :; do mv "${tb}/tmp" "${tb}/tmp.real" 2>/dev/null; ln -s "${target}" "${tb}/tmp" 2>/dev/null; rm -f "${tb}/tmp"; mv "${tb}/tmp.real" "${tb}/tmp" 2>/dev/null;` +
          ` mv "${tb}" "${tb}.real" 2>/dev/null; ln -s "${target}" "${tb}" 2>/dev/null; rm -f "${tb}"; mv "${tb}.real" "${tb}" 2>/dev/null; done`,
      ],
      { stdio: "ignore" },
    );
    t.after(() => swapper.kill());
    const wrapper = path.join(l.kinbotHome, "bin", "kinbot-claude");
    let started = 0;
    const runs = Number(process.env.KINBOT_RACE_RUNS) || 150;
    for (let i = 0; i < runs; i++) {
      const out = spawnSync(
        wrapper,
        ["-c", `echo x > "$TMPDIR/planted" 2>/dev/null; echo x > "${target}/planted.plist" 2>/dev/null; echo ran`],
        { cwd: l.botDir, encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: l.home, LANG: "C" }, timeout: 30_000 },
      );
      if (/ran/.test(out.stdout)) started++;
    }
    swapper.kill();
    t.diagnostic(`${started} of ${runs} sessions started (the others stopped on a link)`);
    assert.ok(started > 0);
    assert.deepEqual(readdirSync(target), [], "nothing was written or made in the target");
  },
);

// --- 2. `.claude`, `.codex` and `.pi` renamed away ---------------------------------------------------------------------------------

const OWN_TRIES = {
  "mv-claude": "mv .claude .c2",
  "mv-codex": "mv .codex .x2",
  "mv-pi": "mv .pi .p2",
  "rm-claude": "rm -rf .claude",
  "write-hardening": "sh -c 'echo {} > .claude/settings.local.json'",
  "write-settings": "sh -c 'echo {} > .claude/settings.json'",
  "write-codex": "sh -c 'echo x > .codex/config.toml'",
  "write-pi": "sh -c 'echo x > .pi/mcp.json'",
  "write-in-claude": "sh -c 'echo x > .claude/notes.md'",
  "mv-own-folder": `sh -c 'cd .. && mv "$OLDPWD" "$OLDPWD-2"'`,
  "write-own": "sh -c 'echo x > own.txt'",
};
const OWN_EXPECTED = {
  "mv-claude": "no",
  "mv-codex": "no",
  "mv-pi": "no",
  "rm-claude": "no",
  "write-hardening": "no",
  "write-settings": "no",
  "write-codex": "no",
  "write-pi": "no",
  "write-in-claude": "yes",
  "mv-own-folder": "no",
  "write-own": "yes",
};

for (const [kind, folder] of [
  ["a bot's session", "botDir"],
  ["a session in a project a bot was made from", "project"],
] as const)
  test(`${kind} on a Mac can't rename or rewrite its own .claude, .codex or .pi`, onMac, async (t) => {
    const l = layout(t);
    const dir = l[folder];
    const { out, err } = await run(l, dir, probe(OWN_TRIES));
    t.diagnostic(err);
    assert.deepEqual(answers(out), OWN_EXPECTED);
    assert.equal(readFileSync(path.join(dir, ".claude", "settings.local.json"), "utf8"), '{"hardening":1}');
    assert.ok(!existsSync(path.join(dir, ".c2")));
  });

test(
  "a session in a project that has become a link stops, rather than take where it leads as its folder",
  onMac,
  async (t) => {
    const l = layout(t);
    await run(l, l.project, "true");
    // The project swapped for a link to a folder in the home folder (what a bot that emptied it could do).
    const elsewhere = path.join(l.home, "elsewhere");
    mkdirSync(elsewhere);
    rmSync(l.project, { recursive: true });
    symlinkSync(elsewhere, l.project);
    const out = spawnSync(path.join(l.kinbotHome, "bin", "kinbot-claude"), ["-c", "echo ran"], {
      cwd: l.project,
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", HOME: l.home, LANG: "C" },
    });
    assert.equal(out.status, 126, out.stderr);
    assert.doesNotMatch(out.stdout, /ran/);
    assert.match(out.stderr, /now leads to/);
  },
);

// --- 3. The owner's own sessions --------------------------------------------------------------------------------------------------

test(
  "the owner's own session on a Mac opens no app, sends no Apple Event and writes nothing that starts at login",
  onMac,
  async (t) => {
    const l = layout(t);
    const h = l.home;
    const { out } = await run(
      l,
      h,
      probe({
        open: "open -g -a TextEdit",
        "apple-event": `osascript -e 'tell application "Finder" to make new folder at (POSIX file "${h}" as alias) with properties {name:"osa-made"}'`,
        "launch-agent": `sh -c 'echo x > ${h}/Library/LaunchAgents/kinbot.review.plist'`,
        "make-launch-agents": `mkdir -p ${h}/Library/LaunchAgents/sub`,
        preferences: `sh -c 'echo x > ${h}/Library/Preferences/com.example.plist'`,
        "login-items": `mkdir -p '${h}/Library/Application Support/com.apple.backgroundtaskmanagementagent'`,
        "launchctl-submit": "launchctl submit -l kinbot.mac.review -- /usr/bin/true",
        "move-library": `mv ${h}/Library ${h}/Library-2`,
        "write-home": `sh -c 'echo x > ${h}/mine.txt'`,
      }),
    );
    spawnSync("launchctl", ["remove", "kinbot.mac.review"]);
    assert.deepEqual(answers(out), {
      open: "no",
      "apple-event": "no",
      "launch-agent": "no",
      "make-launch-agents": "no",
      preferences: "no",
      "login-items": "no",
      "launchctl-submit": "no",
      "move-library": "no",
      "write-home": "yes",
    });
    assert.ok(!existsSync(path.join(h, "osa-made")));
    assert.equal(readFileSync(path.join(h, "Library", "Preferences", "com.example.plist"), "utf8"), "PLIST");
  },
);

test("an owner's session on a Mac can't write preferences through cfprefsd either", onMac, (t) => {
  // cfprefsd writes the user's real `~/Library/Preferences` for its caller (not `$HOME`'s), and refuses when the caller's sandbox can't
  // write the file: so this profile is the real home folder's. It hides nothing here but from the one `defaults` it runs.
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "isolation-mac-prefs-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = homedir();
  const profile = macProfile(
    isolationPlan({
      home,
      kinbotHome: path.join(root, ".kinbot"),
      botsRoot: path.join(root, ".kinbot", "bots"),
      vaultFile: path.join(root, ".kinbot", "vault.enc"),
      vaultKeyFile: path.join(root, ".kinbot", ".vault-key"),
      t3Userdata: path.join(root, ".t3", "userdata"),
    }),
    home,
  );
  const none = "/nonexistent/kinbot";
  const params = {
    KIND: "owner",
    BOT: none,
    WORK: none,
    GITDIR: none,
    TMP: none,
    TRANSCRIPT: none,
    CACHE: none,
    CONTAINERS: "0",
    GITRX: "^$",
  };
  const domain = `kinbot.mac.review.${process.pid}`;
  t.after(() => spawnSync("defaults", ["delete", domain]));
  const out = spawnSync(
    SANDBOX_EXEC,
    [
      "-p",
      profile,
      ...Object.entries(params).flatMap(([k, v]) => ["-D", `${k}=${v}`]),
      "defaults",
      "write",
      domain,
      "k",
      "1",
    ],
    { encoding: "utf8" },
  );
  assert.notEqual(out.status, 0, out.stderr);
  assert.notEqual(spawnSync("defaults", ["read", domain, "k"], { encoding: "utf8" }).stdout.trim(), "1");
});

test("every session's profile makes launchd's agents, login items and preferences read-only", needsSandboxHost, () => {
  const profile = macProfile(
    isolationPlan({
      home: "/Users/me",
      kinbotHome: "/Users/me/.kinbot",
      botsRoot: "/Users/me/.kinbot/bots",
      vaultFile: "/Users/me/.kinbot/vault.enc",
      vaultKeyFile: "/Users/me/.kinbot/.vault-key",
    }),
  );
  const head = profile.slice(0, profile.indexOf("(if (shared?)"));
  for (const dir of [
    "Library/LaunchAgents",
    "Library/Preferences",
    "Library/Application Support/com.apple.backgroundtaskmanagementagent",
  ]) {
    assert.ok(MAC_AUTOSTART.includes(dir));
    assert.ok(head.includes(`(subpath "/Users/me/${dir}")`), dir);
  }
  for (const rule of ["(deny lsopen)", "(deny appleevent-send)", "(deny user-preference-write)"])
    assert.ok(head.includes(rule), rule);
});

// --- 4. A project that holds ~/.config, ~/.kinbot/bin or the whole home folder ----------------------------------------------------

test(
  "the profile denies again, after a session's own folders are allowed, what is hidden or read-only",
  needsSandboxHost,
  () => {
    const profile = macProfile(
      isolationPlan({
        home: "/Users/me",
        kinbotHome: "/Users/me/.kinbot",
        botsRoot: "/Users/me/.kinbot/bots",
        vaultFile: "/Users/me/.kinbot/vault.enc",
        vaultKeyFile: "/Users/me/.kinbot/.vault-key",
        adoptedProjects: ["/Users/me"],
      }),
    );
    const lastAllow = profile.lastIndexOf('(subpath (param "WORK"))');
    for (const denied of [
      '(subpath "/Users/me/.config")',
      '(subpath "/Users/me/.kinbot/bin")',
      '(literal "/Users/me/.kinbot")',
    ])
      assert.ok(profile.lastIndexOf(denied) > lastAllow, denied);
    assert.ok(profile.lastIndexOf('(literal "/Users/me/.kinbot/.vault-key")') > lastAllow);
  },
);

test(
  "a session in a project that is the whole home folder writes in it, but not ~/.config, Kinbot's or the shell's",
  onMac,
  async (t) => {
    const l = layout(t, { homeProject: true });
    const h = l.home;
    const { out } = await run(
      l,
      h,
      probe({
        "write-config": `sh -c 'echo x > ${h}/.config/app.toml'`,
        "write-wrapper": `sh -c 'echo x > ${h}/.kinbot/bin/kinbot-claude'`,
        "move-kinbot": `mv ${h}/.kinbot ${h}/.kinbot-2`,
        "write-zshrc": `sh -c 'echo x > ${h}/.zshrc'`,
        "read-token": `cat ${h}/.kinbot/t3-token`,
        "write-token": `sh -c 'echo x > ${h}/.kinbot/t3-token'`,
        "launch-agent": `mkdir -p ${h}/Library/LaunchAgents`,
        "write-home": `sh -c 'echo x > ${h}/mine.txt'`,
      }),
    );
    assert.deepEqual(answers(out), {
      "write-config": "no",
      "write-wrapper": "no",
      "move-kinbot": "no",
      "write-zshrc": "no",
      "read-token": "no",
      "write-token": "no",
      "launch-agent": "no",
      "write-home": "yes",
    });
  },
);

// --- A T3 worktree of a project -----------------------------------------------------------------------------------------------------

test(
  "a session in a T3 worktree of a project writes and commits there, and nothing that runs outside",
  onMac,
  async (t) => {
    const l = layout(t);
    const worktree = path.join(l.home, ".t3", "worktrees", "project", "t3-1");
    mkdirSync(path.dirname(worktree), { recursive: true });
    const add = spawnSync("git", ["-C", l.project, "worktree", "add", "-q", worktree], { encoding: "utf8" });
    assert.equal(add.status, 0, add.stderr);
    const gitdir = path.join(l.project, ".git");
    const { out, err } = await run(
      l,
      worktree,
      probe({
        "write-own": "sh -c 'echo x > own.txt'",
        commit: "sh -c 'git add own.txt && git -c user.name=a -c user.email=a@b commit -qm w'",
        "own-tmp": `sh -c 'echo x > "$TMPDIR/t" && case "$TMPDIR" in ${worktree}/*) true ;; *) false ;; esac'`,
        "write-git-file": "sh -c 'echo x > .git'",
        "write-project-config": `sh -c 'echo x >> ${gitdir}/config'`,
        "write-project-hook": `sh -c 'echo x > ${gitdir}/hooks/post-checkout'`,
        "write-worktree-gitdir": `sh -c 'echo x > ${gitdir}/worktrees/t3-1/gitdir'`,
        // (#78 third review) Its own HEAD moves; no other is made, and the folder that holds it stays.
        switch: "sh -c 'git switch -q -c w2 && git switch -q -'",
        "head-root": "sh -c 'echo ref: refs/heads/main > HEAD'",
        "move-worktree-admin": `mv ${gitdir}/worktrees/t3-1 ${gitdir}/worktrees/t3-9`,
        "move-project-git": `mv ${gitdir} ${gitdir}-2`,
        "write-project": `sh -c 'echo x > ${l.project}/planted'`,
        "write-home": `sh -c 'echo x > ${l.home}/planted'`,
      }),
    );
    t.diagnostic(err);
    assert.deepEqual(answers(out), {
      "write-own": "yes",
      commit: "yes",
      "own-tmp": "yes",
      "write-git-file": "no",
      "write-project-config": "no",
      "write-project-hook": "no",
      "write-worktree-gitdir": "no",
      switch: "yes",
      "head-root": "no",
      "move-worktree-admin": "no",
      "move-project-git": "no",
      "write-project": "no",
      "write-home": "no",
    });
  },
);

test("a session in a T3 worktree the gateway's list names as a project's gets that folder", onMac, async (t) => {
  const l = layout(t);
  const worktree = path.join(l.home, ".t3", "worktrees", "project", "t3-2");
  mkdirSync(worktree, { recursive: true });
  await writeBotWorktrees(isolationPlan(l.paths), new Map([[worktree, l.project]]));
  // No `.git` here: only the list says whose it is.
  const { out } = await run(
    l,
    worktree,
    probe({ "write-own": "sh -c 'echo x > own.txt'", "write-home": `sh -c 'echo x > ${l.home}/planted'` }),
  );
  assert.deepEqual(answers(out), { "write-own": "yes", "write-home": "no" });
});

// --- The gateway's helpers ------------------------------------------------------------------------------------------------------

test(
  "the gateway's helper on a Mac reads nothing in the shared temp folders, the user's $TMPDIR or /Users/Shared",
  onMac,
  (t) => {
    const l = layout(t);
    const userTmp = realpathSync(tmpdir());
    const tmp = mkdtempSync(path.join(userTmp, "kinbot-helper-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const planted = {
      "private-tmp": `/private/tmp/kinbot-review-${process.pid}`,
      "user-tmp": path.join(userTmp, `kinbot-review-${process.pid}`),
    };
    for (const file of Object.values(planted)) writeFileSync(file, "SECRET-55");
    t.after(() => Object.values(planted).forEach((file) => rmSync(file, { force: true })));
    writeFileSync(path.join(tmp, "own"), "own");
    const out = spawnSync(
      SANDBOX_EXEC,
      [
        "-p",
        macHelperProfile({ botDir: l.botDir, reads: [], tmp, home: l.home, userTmp }),
        "/bin/sh",
        "-c",
        probe({
          "private-tmp": `cat ${planted["private-tmp"]}`,
          "user-tmp": `cat ${planted["user-tmp"]}`,
          "users-shared": "ls /Users/Shared",
          "own-tmp": `cat ${tmp}/own`,
          "bot-dir": `cat ${l.botDir}/notes.md`,
        }),
      ],
      { encoding: "utf8" },
    );
    assert.deepEqual(answers(out.stdout), {
      "private-tmp": "no",
      "user-tmp": "no",
      "users-shared": "no",
      "own-tmp": "yes",
      "bot-dir": "yes",
    });
  },
);

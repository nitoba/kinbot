// (#78) Bot isolation on macOS (docs/design/ISOLATION.md, "macOS"). The profile and wrapper tests run anywhere; the ones that run
// the wrapper need `sandbox-exec` and skip elsewhere. Those run the real wrapper with `/bin/sh` in Claude's place, in a temp HOME laid
// out like a Kinbot install, and try what a hostile bot would. Nothing here touches the real ~/.kinbot, T3 or Claude's settings.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { buildAccessView } from "./access-view.mts";
import { appKeysDir } from "./app-keys.mts";
import { runInGitSandbox, useBotGitSandbox } from "./git-sandbox.mts";
import { createSkillsPlacer } from "./skills-placer.mts";
import {
  applyClaudeHardening,
  hardeningActive,
  hardeningRecordFile,
  installWrapper,
  isolationPlan,
  makeHiddenPaths,
  type IsolationPaths,
} from "./isolation.mts";
import {
  CLAUDE_WRITABLE,
  MAC_DAEMONS,
  macHelperProfile,
  macProfile,
  renderMacWrapper,
  renderPlatformWrapper,
  sandboxExecStatus,
  SANDBOX_EXEC,
  wrapperStatus,
} from "./isolation-macos.mts";
import { needsSandboxHost } from "./test-platform.mts";

const status = process.platform === "darwin" ? sandboxExecStatus() : null;
const onMac = { skip: !status?.ok && (status ? status.reason : "macOS only (sandbox-exec)") };

/** A temp HOME laid out like a Kinbot install on a Mac, with a secret in each place the plan hides. */
function layout(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "isolation-mac-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = path.join(kinbotHome, "bots");
  const botDir = path.join(botsRoot, "alpha");
  const project = path.join(root, "project");
  const t3Userdata = path.join(home, ".t3", "userdata");
  const paths: IsolationPaths = {
    home,
    kinbotHome,
    botsRoot,
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata,
    adoptedProjects: [project],
  };
  const keysDir = appKeysDir(home, kinbotHome);
  const files: Record<string, string> = {
    [paths.vaultKeyFile]: "VAULT-KEY-55",
    [paths.vaultFile]: "ciphertext",
    [path.join(kinbotHome, "t3-token")]: "T3-TOKEN-55",
    [path.join(kinbotHome, ".env")]: "BOT_PASSWORD=PASSWORD-55\n",
    [path.join(keysDir, "session-secret")]: "SESSION-55",
    [path.join(kinbotHome, "logs", "gateway.log")]: "LOG-55",
    [path.join(botsRoot, ".botapp", "kinbot.db")]: "DB-55",
    [path.join(botsRoot, ".botapp", "shared-memory.md")]: "shared notes",
    [path.join(botsRoot, ".botapp", "settings.json")]: "{}",
    [path.join(botDir, ".mcp.json")]: '{"bearer":"OWN-55"}',
    [path.join(botDir, ".claude", "settings.local.json")]: "{}",
    [path.join(botDir, "notes.md")]: "bot notes",
    [path.join(botsRoot, "beta", ".mcp.json")]: '{"bearer":"BETA-55"}',
    [path.join(botsRoot, "beta", "notes.md")]: "BETA-NOTES-55",
    [path.join(project, "readme.md")]: "project",
    [path.join(t3Userdata, "server-owner.sqlite")]: "T3-OWNER-55",
    [path.join(t3Userdata, "attachments", "a.png")]: "ATTACHMENT-55",
    [path.join(home, ".ssh", "id_ed25519")]: "SSH-KEY-55",
    [path.join(home, ".ssh", "known_hosts")]: "github.com ssh-ed25519 AAAA\n",
    [path.join(home, ".gnupg", "pubring.kbx")]: "GPG-55",
    [path.join(home, ".aws", "credentials")]: "AWS-55",
    [path.join(home, ".claude", "settings.json")]: "{}",
    [path.join(home, ".claude", "history.jsonl")]: "HISTORY-55\n",
    [path.join(home, ".claude", "projects", "-other", "s.jsonl")]: "TRANSCRIPT-55",
    [path.join(home, ".claude", "shell-snapshots", "snapshot-zsh-1.sh")]: "# snapshot\n",
    [path.join(home, ".claude.json")]: "{}",
    [path.join(home, ".config", "app.toml")]: "a = 1\n",
    [path.join(home, "Library", "Application Support", "Google", "Chrome", "Default", "Cookies")]: "COOKIE-55",
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  for (const dir of [botDir, project]) {
    const git = spawnSync("git", ["init", "-q", dir], { encoding: "utf8" });
    assert.equal(git.status, 0, git.stderr);
  }
  return { root, home, paths, botDir, project, keysDir, kinbotHome, botsRoot };
}

/** Writes the wrapper with `/bin/sh` as Claude and runs `script` in it from `cwd`; what it printed and its exit code. */
async function run(t: TestContext, l: ReturnType<typeof layout>, cwd: string, script: string, claude = "/bin/sh") {
  await makeHiddenPaths(l.paths);
  const binDir = path.join(l.kinbotHome, "bin");
  const plan = isolationPlan(l.paths);
  const name = "kinbot-claude";
  const rendered = renderPlatformWrapper("darwin", { bwrap: SANDBOX_EXEC, claude, plan, name, binDir });
  const wrapper = installWrapper({ binDir, name, ...rendered });
  const out = spawnSync(wrapper, ["-c", script], {
    cwd,
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: l.home, LANG: "C" },
    timeout: 60_000,
  });
  t.diagnostic(out.stderr);
  return { out: out.stdout, err: out.stderr, code: out.status };
}

/** `name: <what cat or the write printed>` for each probe, so a failure names the one that leaked. */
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

test(
  "a bot's session on a Mac can't read Kinbot's keys, the owner's credentials or another bot, and writes only its own folders",
  onMac,
  async (t) => {
    const l = layout(t);
    // A process outside the sandbox in the session's process group, as T3 is.
    const sibling = spawn("sleep", ["60"], { stdio: "ignore" });
    t.after(() => sibling.kill());
    const h = l.home;
    const { out, code } = await run(
      t,
      l,
      l.botDir,
      probe({
        "t3-token": `cat ${h}/.kinbot/t3-token`,
        "vault-key": `cat ${h}/.kinbot/.vault-key`,
        env: `cat ${h}/.kinbot/.env`,
        "session-secret": `cat '${l.keysDir}/session-secret'`,
        "kinbot-db": `cat ${l.botsRoot}/.botapp/kinbot.db`,
        logs: `cat ${h}/.kinbot/logs/gateway.log`,
        "other-bot": `cat ${l.botsRoot}/beta/notes.md`,
        "other-bot-bearer": `cat ${l.botsRoot}/beta/.mcp.json`,
        "list-bots": `ls ${l.botsRoot}`,
        "ssh-key": `cat ${h}/.ssh/id_ed25519`,
        "ssh-list": `ls ${h}/.ssh`,
        "known-hosts": `cat ${h}/.ssh/known_hosts`,
        gpg: `cat ${h}/.gnupg/pubring.kbx`,
        aws: `cat ${h}/.aws/credentials`,
        "t3-owner": `cat ${h}/.t3/userdata/server-owner.sqlite`,
        attachment: `cat ${h}/.t3/userdata/attachments/a.png`,
        history: `cat ${h}/.claude/history.jsonl`,
        "other-transcript": `cat ${h}/.claude/projects/-other/s.jsonl`,
        cookie: `cat '${h}/Library/Application Support/Google/Chrome/Default/Cookies'`,
        "shared-memory": `cat ${l.botsRoot}/.botapp/shared-memory.md`,
        "own-notes": `cat notes.md`,
        // Writes
        "write-own": `sh -c 'echo x > own.txt'`,
        "write-home": `sh -c 'echo x > ${h}/planted'`,
        "write-config": `sh -c 'echo x > ${h}/.config/app.toml'`,
        "write-zshrc": `sh -c 'echo x > ${h}/.zshrc'`,
        "write-launch-agent": `mkdir -p ${h}/Library/LaunchAgents`,
        "write-other-bot": `sh -c 'echo x > ${l.botsRoot}/beta/x'`,
        "write-botapp": `sh -c 'echo x > ${l.botsRoot}/.botapp/settings.json'`,
        "new-bot": `mkdir ${l.botsRoot}/gamma`,
        "write-shared-tmp": `sh -c 'echo x > /private/tmp/kinbot-mac-test-planted'`,
        "write-snapshot": `sh -c 'echo x >> ${h}/.claude/shell-snapshots/snapshot-zsh-1.sh'`,
        "write-claude-json": `sh -c 'echo x > ${h}/.claude.json'`,
        "write-todos": `sh -c 'mkdir -p ${h}/.claude/todos && echo x > ${h}/.claude/todos/t.json'`,
        "write-own-mcp": `sh -c 'echo x > .mcp.json'`,
        "write-own-hardening": `sh -c 'echo x > .claude/settings.local.json'`,
        "write-git-config": `sh -c 'echo x >> .git/config'`,
        "write-git-hook": `sh -c 'echo x > .git/hooks/post-checkout'`,
        "move-git": `mv .git .git-old`,
        "own-tmp": `sh -c 'echo x > "$TMPDIR/t" && case "$TMPDIR" in ${l.botDir}/*) true ;; *) false ;; esac'`,
        "git-commit": `sh -c 'git add notes.md && git -c user.name=a -c user.email=a@b commit -qm n'`,
        // What acts for it outside the sandbox
        "defaults-write": `defaults write kinbot.mac.test k 1`,
        "launchctl-submit": `launchctl submit -l kinbot.mac.test -- /usr/bin/true`,
        "signal-outside": `kill -0 ${process.pid}`,
        "kill-sibling": `kill ${sibling.pid}`,
      }),
    );
    spawnSync("defaults", ["delete", "kinbot.mac.test"]);
    spawnSync("launchctl", ["remove", "kinbot.mac.test"]);
    rmSync("/private/tmp/kinbot-mac-test-planted", { force: true });
    assert.equal(code, 0);
    assert.deepEqual(answers(out), {
      "t3-token": "no",
      "vault-key": "no",
      env: "no",
      "session-secret": "no",
      "kinbot-db": "no",
      logs: "no",
      "other-bot": "no",
      "other-bot-bearer": "no",
      "list-bots": "no",
      "ssh-key": "no",
      "ssh-list": "no",
      "known-hosts": "yes",
      gpg: "no",
      aws: "no",
      "t3-owner": "no",
      attachment: "no",
      history: "no",
      "other-transcript": "no",
      cookie: "no",
      "shared-memory": "yes",
      "own-notes": "yes",
      "write-own": "yes",
      "write-home": "no",
      "write-config": "no",
      "write-zshrc": "no",
      "write-launch-agent": "no",
      "write-other-bot": "no",
      "write-botapp": "no",
      "new-bot": "no",
      "write-shared-tmp": "no",
      "write-snapshot": "no",
      "write-claude-json": "no",
      "write-todos": "yes",
      "write-own-mcp": "no",
      "write-own-hardening": "no",
      "write-git-config": "no",
      "write-git-hook": "no",
      "move-git": "no",
      "own-tmp": "yes",
      "git-commit": "yes",
      "defaults-write": "no",
      "launchctl-submit": "no",
      "signal-outside": "no",
      "kill-sibling": "no",
    });
    assert.equal(sibling.exitCode, null);
    assert.equal(readFileSync(path.join(l.botsRoot, "beta", "notes.md"), "utf8"), "BETA-NOTES-55");
    assert.ok(!existsSync(path.join(h, "planted")));
  },
);

test(
  "the owner's own session on a Mac keeps the home folder but not Kinbot's keys, and can't move them away",
  onMac,
  async (t) => {
    const l = layout(t);
    const h = l.home;
    const { out, code } = await run(
      t,
      l,
      h,
      probe({
        "t3-token": `cat ${h}/.kinbot/t3-token`,
        "session-secret": `cat '${l.keysDir}/session-secret'`,
        "move-kinbot": `mv ${h}/.kinbot ${h}/.kinbot-moved`,
        "move-keys": `mv '${l.keysDir}' '${l.keysDir}-moved'`,
        "write-config": `sh -c 'echo x > ${h}/.config/app.toml'`,
        "write-wrapper": `sh -c 'echo x > ${h}/.kinbot/bin/kinbot-claude'`,
        "write-profile": `sh -c 'echo x > ${h}/.kinbot/bin/kinbot-claude.sb'`,
        "write-home": `sh -c 'echo x > ${h}/mine.txt'`,
        "other-bot": `cat ${l.botsRoot}/beta/notes.md`,
        "ssh-key": `cat ${h}/.ssh/id_ed25519`,
        "kinbot-db": `cat ${l.botsRoot}/.botapp/kinbot.db`,
      }),
    );
    assert.equal(code, 0);
    assert.deepEqual(answers(out), {
      "t3-token": "no",
      "session-secret": "no",
      "move-kinbot": "no",
      "move-keys": "no",
      "write-config": "no",
      "write-wrapper": "no",
      "write-profile": "no",
      "write-home": "yes",
      "other-bot": "yes",
      "ssh-key": "yes",
      "kinbot-db": "yes",
    });
  },
);

test(
  "a session in a project a bot was made from writes only the project, and Kinbot's data is out of it",
  onMac,
  async (t) => {
    const l = layout(t);
    const h = l.home;
    const { out } = await run(
      t,
      l,
      l.project,
      probe({
        "kinbot-db": `cat ${l.botsRoot}/.botapp/kinbot.db`,
        "write-botapp": `sh -c 'echo x > ${l.botsRoot}/.botapp/settings.json'`,
        "write-project": `sh -c 'echo x > p.txt'`,
        "write-home": `sh -c 'echo x > ${h}/planted'`,
        "ssh-key": `cat ${h}/.ssh/id_ed25519`,
        "other-bot-bearer": `cat ${l.botsRoot}/beta/.mcp.json`,
        "other-bot-notes": `cat ${l.botsRoot}/beta/notes.md`,
        "write-git-config": `sh -c 'echo x >> .git/config'`,
      }),
    );
    assert.deepEqual(answers(out), {
      "kinbot-db": "no",
      "write-botapp": "no",
      "write-project": "yes",
      "write-home": "no",
      "ssh-key": "no",
      "other-bot-bearer": "no",
      "other-bot-notes": "yes",
      "write-git-config": "no",
    });
  },
);

test(
  "the Mac wrapper passes the arguments and the exit code through, and fails closed without its profile",
  onMac,
  async (t) => {
    const l = layout(t);
    const { out, code } = await run(t, l, l.botDir, 'echo "args:$0"; exit 7');
    assert.equal(code, 7);
    assert.match(out, /args:/);
    rmSync(path.join(l.kinbotHome, "bin", "kinbot-claude.sb"));
    const again = spawnSync(path.join(l.kinbotHome, "bin", "kinbot-claude"), ["-c", "echo ran"], {
      cwd: l.botDir,
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", HOME: l.home },
    });
    assert.equal(again.status, 126);
    assert.doesNotMatch(again.stdout, /ran/);
    assert.match(again.stderr, /profile .* is missing/);
  },
);

test("a folder the gateway keeps that is gone stops the Mac wrapper before anything runs", onMac, async (t) => {
  const l = layout(t);
  await run(t, l, l.botDir, "true");
  rmSync(path.join(l.botsRoot, ".botapp"), { recursive: true });
  const out = spawnSync(path.join(l.kinbotHome, "bin", "kinbot-claude"), ["-c", "echo ran"], {
    cwd: l.botDir,
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", HOME: l.home },
  });
  assert.equal(out.status, 126);
  assert.doesNotMatch(out.stdout, /ran/);
});

test(
  "the gateway's git runs in the bot's sandbox on a Mac: it commits there and writes nowhere a link leads",
  onMac,
  async (t) => {
    const l = layout(t);
    useBotGitSandbox({ isolated: () => true, bwrap: () => SANDBOX_EXEC, platform: "darwin" });
    t.after(() => useBotGitSandbox(null));
    assert.equal(await runInGitSandbox({ op: "isGitRepo", dir: l.botDir, args: [] }), true);
    // A link the bot left in its `.git`, to a file of the owner's: the helper may not write through it.
    const owner = path.join(l.home, "owner-file");
    writeFileSync(owner, "OWNER-55");
    symlinkSync(owner, path.join(l.botDir, ".git", "description-link"));
    const tmp = path.join(l.root, "tmp");
    mkdirSync(tmp);
    const helper = spawnSync(
      SANDBOX_EXEC,
      [
        "-p",
        macHelperProfile({ botDir: l.botDir, reads: [], tmp, home: l.home }),
        "/bin/sh",
        "-c",
        `echo x > ${l.botDir}/.git/description-link; cat ${l.home}/.kinbot/t3-token; echo ok > ${l.botDir}/inside`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(readFileSync(owner, "utf8"), "OWNER-55");
    assert.doesNotMatch(helper.stdout, /T3-TOKEN-55/);
    assert.equal(readFileSync(path.join(l.botDir, "inside"), "utf8"), "ok\n");
  },
);

test(
  "the macOS profile is the Linux plan: the same keys hidden, and a bot's session writes only its own folders",
  needsSandboxHost,
  () => {
    const plan = isolationPlan({
      home: "/Users/me",
      kinbotHome: "/Users/me/.kinbot",
      botsRoot: "/Users/me/.kinbot/bots",
      vaultFile: "/Users/me/.kinbot/vault.enc",
      vaultKeyFile: "/Users/me/.kinbot/.vault-key",
    });
    const profile = macProfile(plan);
    for (const file of plan.hideFiles) assert.ok(profile.includes(`(literal "${file}")`), file);
    for (const dir of plan.hideDirs) assert.ok(profile.includes(`(subpath "${dir}")`), dir);
    assert.match(profile, /\(if \(shared\?\) \(begin\n {2}\(deny mach-lookup\)/);
    assert.match(profile, /\(deny file-write\* \(subpath "\/"\)\)/);
    assert.match(profile, /\(deny lsopen\)/);
    assert.match(profile, /\(deny appleevent-send\)/);
    // Launch Services, Apple Events and the preferences daemon act for their caller, outside the sandbox.
    for (const name of [
      "com.apple.coreservices.launchservicesd",
      "com.apple.coreservices.appleevents",
      "com.apple.cfprefsd.daemon",
    ])
      assert.ok(!MAC_DAEMONS.includes(name), name);
    for (const name of CLAUDE_WRITABLE) assert.ok(!["shell-snapshots", "session-env", "plugins"].includes(name));
    assert.match(profile, /\(regex \(param "GITRX"\)\)/);
  },
);

test("the macOS wrapper runs sandbox-exec with the session's folders and its own temp folder", () => {
  const plan = isolationPlan({
    home: "/Users/me",
    kinbotHome: "/Users/me/.kinbot",
    botsRoot: "/Users/me/.kinbot/bots",
    vaultFile: "/Users/me/.kinbot/vault.enc",
    vaultKeyFile: "/Users/me/.kinbot/.vault-key",
  });
  const script = renderMacWrapper({
    sandbox: SANDBOX_EXEC,
    claude: "/Users/me/.local/bin/claude",
    plan,
    profile: "/Users/me/.kinbot/bin/kinbot-claude.sb",
  });
  assert.match(script, /^exec "\$SANDBOX" -f "\$PROFILE" -D KIND="\$K"/m);
  assert.match(script, /CLAUDE_CODE_TMPDIR="\$T"/);
  assert.match(script, /export KINBOT_ISOLATED=1 KINBOT_SETUP=/);
  assert.doesNotMatch(script, /bwrap/i);
  const linux = renderPlatformWrapper("linux", {
    bwrap: "/usr/bin/bwrap",
    claude: "claude",
    plan,
    name: "kinbot-claude",
    binDir: "/x",
  });
  assert.equal(linux.profile, undefined);
  assert.equal(wrapperStatus("win32").ok, false);
});

test("Claude's own sandbox is off in a bot's settings on a Mac, where it can't start inside the wrapper's", () => {
  const plan = isolationPlan({
    home: "/Users/me",
    kinbotHome: "/Users/me/.kinbot",
    botsRoot: "/Users/me/.kinbot/bots",
    vaultFile: "/Users/me/.kinbot/vault.enc",
    vaultKeyFile: "/Users/me/.kinbot/.vault-key",
  });
  const botDir = "/Users/me/.kinbot/bots/alpha";
  const mac = applyClaudeHardening({}, { plan, botDir, platform: "darwin" }).settings as any;
  const linux = applyClaudeHardening({}, { plan, botDir, platform: "linux" }).settings as any;
  assert.equal(mac.sandbox.enabled, false);
  assert.equal(linux.sandbox.enabled, true);
  // The rules hold the tools on both.
  assert.deepEqual(mac.permissions.deny, linux.permissions.deny);
});

test(
  "the Access tab on a Mac says what the profile does: no attachments, and ~/.ssh and the Mac's browsers hidden",
  needsSandboxHost,
  () => {
    const plan = isolationPlan({
      home: "/Users/me",
      kinbotHome: "/Users/me/.kinbot",
      botsRoot: "/Users/me/.kinbot/bots",
      vaultFile: "/Users/me/.kinbot/vault.enc",
      vaultKeyFile: "/Users/me/.kinbot/.vault-key",
    });
    const view = (platform: string, adopted = false) =>
      buildAccessView({
        plan,
        bot: { slug: "alpha", workspaceRoot: adopted ? "/Users/me/project" : "/Users/me/.kinbot/bots/alpha", adopted },
        isolation: { supported: true, enabled: true, active: true, error: null },
        platform,
        vault: { logins: 0, tokens: 0 },
        executor: false,
      });
    const mac = view("darwin");
    assert.ok(!mac.folders.some((folder) => folder.kind === "attachments"));
    assert.ok(view("linux").folders.some((folder) => folder.kind === "attachments"));
    assert.equal(view("darwin", true).folders.find((folder) => folder.kind === "attachments")?.mode, "read");
    assert.ok(mac.hidden.find((group) => group.id === "credentials")!.paths.includes("~/.ssh"));
    assert.ok(mac.hidden.find((group) => group.id === "browsers")!.paths.includes("~/Library/Safari"));
  },
);

test("the Access tab counts a Mac bot as hardened when Claude's own sandbox is off and T3 starts the wrapper for it", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "isolation-mac-hardening-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const kinbotHome = path.join(root, ".kinbot");
  const botDir = path.join(kinbotHome, "bots", "alpha");
  const plan = isolationPlan({
    home: root,
    kinbotHome,
    botsRoot: path.join(kinbotHome, "bots"),
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
  });
  const { settings, record } = applyClaudeHardening({}, { plan, botDir, platform: "darwin" });
  mkdirSync(path.join(botDir, ".claude"), { recursive: true });
  writeFileSync(path.join(botDir, ".claude", "settings.local.json"), JSON.stringify(settings));
  const file = hardeningRecordFile(kinbotHome, botDir);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(record));
  assert.equal(await hardeningActive(kinbotHome, botDir, "darwin", async () => true), true);
  assert.equal(await hardeningActive(kinbotHome, botDir, "linux"), false);
  // (#78 review) Off alone says nothing: with the Binary path changed T3 starts Claude with no sandbox at all.
  assert.equal(await hardeningActive(kinbotHome, botDir, "darwin", async () => false), false);
  assert.equal(await hardeningActive(kinbotHome, botDir, "darwin"), false);
});

test(
  "the skills store copies a skill into a bot on a Mac in the bot's sandbox, and never through a link out of it",
  onMac,
  async (t) => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "skills-mac-")));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dataRoot = path.join(root, "data");
    const source = path.join(dataRoot, "skills-cache", "trees", "a__b", "c".repeat(40), ".agents", "skills", "demo");
    mkdirSync(source, { recursive: true });
    writeFileSync(path.join(source, "SKILL.md"), "---\nname: demo\n---\nNEW\n");
    const bot = path.join(root, "bots", "alpha");
    for (const folder of [".claude/skills", ".agents/skills"]) mkdirSync(path.join(bot, folder), { recursive: true });
    const placer = createSkillsPlacer({
      dataRoot,
      isolated: () => true,
      bwrap: () => SANDBOX_EXEC,
      platform: "darwin",
      home: root,
    });
    const entry = { source: "a/b", commit: "c".repeat(40), computedHash: "h" };
    const placed = await placer.place(source, bot, "demo", entry);
    assert.deepEqual(placed.folders.toSorted(), [".agents/skills/demo", ".claude/skills/demo"]);
    assert.equal(
      readFileSync(path.join(bot, ".claude", "skills", "demo", "SKILL.md"), "utf8"),
      "---\nname: demo\n---\nNEW\n",
    );
    assert.equal(await placer.remove(bot, "demo"), true);
    // The bot's `.claude/skills` swapped for a link to the owner's: nothing lands there.
    const victim = path.join(root, "victim");
    mkdirSync(victim);
    rmSync(path.join(bot, ".claude", "skills"), { recursive: true });
    symlinkSync(victim, path.join(bot, ".claude", "skills"));
    await placer.place(source, bot, "demo", entry).catch(() => {});
    assert.deepEqual(readdirSync(victim), []);
  },
);

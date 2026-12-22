// (#168, #167, #159, #164) What a bot's session can still reach or plant on the owner's computer, with real bubblewrap and a HOME made
// for the test (never the real one): the desktop's sockets, start-up files and git hooks, the PATH folders, and browser and app profiles.
// The owner's own session through the same wrapper keeps all of it.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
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
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { buildAccessView } from "./access-view.mts";
import {
  applyClaudeHardening,
  bwrapStatus,
  hardeningActive,
  hardeningRecordFile,
  installWrapper,
  isolationPlan,
  pathFolders,
  renderWrapper,
  syncClaudeHardening,
  writeContainerBots,
  writeOwnerRepos,
} from "./isolation.mts";
import { ownersConversations } from "./people-lock-testkit.mts";
import { needsSandboxHost } from "./test-platform.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && (bwrap.ok ? "" : bwrap.reason) };
const SECRET = "OWNER-SECRET-REACH";

function write(file: string, text = SECRET) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

type Shell = { name: string; shell: string[]; path: string };
const found = (name: string) =>
  (process.env.PATH ?? "")
    .split(":")
    .map((dir) => path.join(dir, name))
    .find((file) => existsSync(file));
/** Each kind of POSIX sh here (the wrapper must run in dash, busybox and bash), with the PATH it is run with. */
function shells(t: TestContext): Shell[] {
  const all: Shell[] = [{ name: "sh", shell: [], path: process.env.PATH! }];
  const dash = found("dash");
  if (dash) all.push({ name: "dash", shell: [dash], path: process.env.PATH! });
  const busybox = found("busybox");
  if (busybox) {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "busybox-")));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const name of execFileSync(busybox, ["--list"], { encoding: "utf8" }).split("\n"))
      if (name) symlinkSync(busybox, path.join(dir, name));
    all.push({ name: "busybox", shell: [busybox, "sh"], path: dir });
  }
  return all;
}

/** A temp HOME with the bot `alpha`, a project a bot was made from, a repository of the owner's, and runtime folders. */
function install(t: TestContext, sh: Shell = { name: "sh", shell: [], path: process.env.PATH! }) {
  const root = mkdtempSync(path.join(tmpdir(), "reach-"));
  // The X servers' folder is the system's (`/tmp/.X11-unix`); the test's own, apart from the home.
  const x11 = mkdtempSync("/tmp/reach-x11-");
  t.after(() => [root, x11].forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const l = {
    root,
    home,
    x11,
    runtime: path.join(root, "run"),
    system: path.join(root, "sys"),
    alpha: path.join(kinbotHome, "bots", "alpha"),
    project: path.join(home, "work", "project"),
    repo: path.join(home, "code", "repo"),
    own: path.join(home, "own"),
  };
  const plan = isolationPlan({
    home,
    kinbotHome,
    botsRoot: path.join(kinbotHome, "bots"),
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
    runtimeDir: l.runtime,
    adoptedProjects: [l.project],
    containers: { systemDir: l.system, x11Dir: x11 },
  });
  for (const dir of [...plan.required, l.alpha, path.join(l.alpha, ".bot"), path.join(l.project, ".bot"), l.own])
    mkdirSync(dir, { recursive: true });
  for (const dir of [l.repo, l.project]) execFileSync("git", ["init", "-q", dir]);
  const fake = path.join(root, "fake-claude");
  ownersConversations(plan);
  const wrapper = installWrapper({
    binDir: path.join(kinbotHome, "bin"),
    script: renderWrapper({ bwrap: (bwrap as { bwrap?: string }).bwrap ?? "bwrap", claude: fake, plan }),
  });
  const run = (cwd: string, script: string, env: Record<string, string> = {}) => {
    writeFileSync(fake, `#!/bin/sh\n${script}\n`);
    chmodSync(fake, 0o755);
    const [command, ...args] = [...sh.shell, wrapper];
    const result = spawnSync(command!, args, {
      cwd,
      env: { PATH: sh.path, HOME: home, XDG_RUNTIME_DIR: l.runtime, ...env },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `${sh.name}: ${result.stderr}${result.stdout}`);
    return result;
  };
  /** What `cat` reads of each file in a session started in `cwd`: the text, or "" when it reads empty or isn't there. */
  const reads = (cwd: string, files: string[], env?: Record<string, string>) => {
    const out = run(
      cwd,
      files.map((file) => `printf '%s\\t%s\\n' '${file}' "$(cat '${file}' 2>/dev/null)"`).join("\n"),
      env,
    ).stdout;
    return Object.fromEntries(
      out
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("\t") as [string, string]),
    );
  };
  /** "ok" or "denied" for each shell command, in a session started in `cwd`. */
  const tries = (cwd: string, commands: Record<string, string>, env?: Record<string, string>) => {
    const out = run(
      cwd,
      Object.entries(commands)
        .map(
          ([name, command]) => `if ( ${command} ) 2>/dev/null; then echo '${name}=ok'; else echo '${name}=denied'; fi`,
        )
        .join("\n"),
      env,
    ).stdout;
    return Object.fromEntries(
      out
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("=") as [string, string]),
    );
  };
  return { ...l, plan, wrapper, run, reads, tries, PATH: sh.path, sh: sh.name };
}

/** A socket of the test's own. */
async function socket(t: TestContext, file: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  const server = net.createServer((one) => one.end()).listen(file);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => void server.close());
  return file;
}

const hooks = (dir: string) => path.join(dir, ".git", "hooks", "pre-commit");
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=o", "-c", "user.email=o@x", "-C", cwd, ...args], { encoding: "utf8" });

const seen = (l: ReturnType<typeof install>, cwd: string, files: string[], env?: Record<string, string>) =>
  l
    .run(cwd, files.map((file) => `[ -S '${file}' ] && echo '${file}'`).join("\n") + "\ntrue", env)
    .stdout.split("\n")
    .filter(Boolean);

test(
  "#168: the screen, sound, keyring and system bus are gone from a bot's session; the SSH agent stays",
  needsBwrap,
  async (t) => {
    for (const sh of shells(t)) {
      const l = install(t, sh);
      const hidden = [
        await socket(t, path.join(l.system, "dbus", "system_bus_socket")),
        await socket(t, path.join(l.runtime, "wayland-0")),
        await socket(t, path.join(l.runtime, "pipewire-0")),
        await socket(t, path.join(l.runtime, "pulse", "native")),
        await socket(t, path.join(l.runtime, "keyring", "control")),
        await socket(t, path.join(l.runtime, "at-spi", "bus_0")),
        await socket(t, path.join(l.x11, "X0")),
      ];
      const agent = await socket(t, path.join(l.runtime, "gcr", "ssh"));
      const kept = [
        agent,
        await socket(t, path.join(l.runtime, "kept-by-an-app")),
        await socket(t, path.join(l.x11, "X20")),
      ];
      const xauth = path.join(l.runtime, ".mutter-Xwaylandauth.ABC123");
      write(xauth);
      const env = { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0", XAUTHORITY: xauth, SSH_AUTH_SOCK: agent };
      for (const cwd of [l.alpha, l.project]) {
        assert.deepEqual(seen(l, cwd, [...hidden, ...kept], env), kept, cwd);
        assert.equal(l.reads(cwd, [xauth], env)[xauth], "", "Xwayland's key");
        assert.equal(
          l.run(cwd, 'echo "${DISPLAY:-none} ${WAYLAND_DISPLAY:-none} ${XAUTHORITY:-none} $SSH_AUTH_SOCK"', env).stdout,
          `none none none ${agent}\n`,
        );
      }
      // The SSH agent at the top of the runtime folder, or outside it, stays too.
      const plain = await socket(t, path.join(l.runtime, "ssh-agent.socket"));
      assert.deepEqual(seen(l, l.alpha, [plain], { SSH_AUTH_SOCK: plain }), [plain]);
      assert.deepEqual(seen(l, l.own, [...hidden, ...kept], env), [...hidden, ...kept], "the owner's own session");
      assert.equal(l.reads(l.own, [xauth], env)[xauth], SECRET);
      // A bot the owner allowed Podman and Docker keeps today's reach: it can leave the sandbox anyway.
      await writeContainerBots(l.plan, [l.alpha]);
      assert.deepEqual(seen(l, l.alpha, [...hidden, ...kept], env), [...hidden, ...kept]);
    }
  },
);

test(
  "#168: where the runtime folder can't be emptied, what is there now is covered, the agent too",
  needsBwrap,
  async (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), "reach-bw-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const bin = path.join(dir, "bwrap");
    writeFileSync(
      bin,
      `#!/bin/sh\ncase "$*" in *--perms*) exit 1 ;; esac\nexec ${(bwrap as { bwrap: string }).bwrap} "$@"\n`,
    );
    chmodSync(bin, 0o755);
    const l = install(t);
    // The same plan, a bubblewrap that refuses `--perms` (older than 0.5).
    writeFileSync(l.wrapper, renderWrapper({ bwrap: bin, claude: path.join(l.root, "fake-claude"), plan: l.plan }));
    const wayland = await socket(t, path.join(l.runtime, "wayland-0"));
    const agent = await socket(t, path.join(l.runtime, "gcr", "ssh"));
    const other = await socket(t, path.join(l.runtime, "gcr", "other"));
    const xauth = path.join(l.runtime, ".mutter-Xwaylandauth.Q");
    write(xauth);
    const env = { SSH_AUTH_SOCK: agent };
    assert.deepEqual(seen(l, l.alpha, [wayland, agent, other], env), [agent]);
    assert.equal(l.reads(l.alpha, [xauth], env)[xauth], "");
  },
);

test(
  "#167: start-up files, ~/.ssh and your repositories' .git are locked; nothing is left in your home",
  needsBwrap,
  async (t) => {
    for (const sh of shells(t)) {
      const l = install(t, sh);
      for (const name of [".gitconfig", ".npmrc", ".bashrc"]) write(path.join(l.home, name), "mine\n");
      write(path.join(l.home, ".ssh", "id_ed25519"), "KEY\n");
      write(path.join(l.home, ".ssh", "known_hosts"), "");
      const before = readdirSync(l.home).toSorted();
      const listed = await writeOwnerRepos(l.plan, [l.repo, l.project, l.alpha, l.home, "/"]);
      assert.deepEqual(listed, [l.project, l.repo].toSorted(), "never a bot's folder, the home folder or the root");
      const commands = {
        gitconfig: `echo '[core] hooksPath=/x' >> '${path.join(l.home, ".gitconfig")}'`,
        npmrc: `echo 'node-options=--require /x' >> '${path.join(l.home, ".npmrc")}'`,
        zlogin: `echo planted > '${path.join(l.home, ".zlogin")}'`,
        xinitrc: `echo planted > '${path.join(l.home, ".xinitrc")}'`,
        sshConfig: `echo 'Host *' > '${path.join(l.home, ".ssh", "config")}'`,
        sshRc: `echo planted > '${path.join(l.home, ".ssh", "rc")}'`,
        knownHosts: `echo 'host key' >> '${path.join(l.home, ".ssh", "known_hosts")}'`,
        sshKey: `cat '${path.join(l.home, ".ssh", "id_ed25519")}' >/dev/null`,
        repoHook: `echo planted > '${hooks(l.repo)}'`,
        repoConfig: `echo '[core] fsmonitor=/x' >> '${path.join(l.repo, ".git", "config")}'`,
        projectHook: `echo planted > '${hooks(l.project)}'`,
        ownFile: `echo ok > '${path.join(l.alpha, "notes.md")}'`,
      };
      const bot = l.tries(l.alpha, commands);
      for (const name of ["gitconfig", "npmrc", "sshConfig", "sshRc", "repoHook", "repoConfig", "projectHook"])
        assert.equal(bot[name], "denied", name);
      for (const name of ["knownHosts", "sshKey", "ownFile", "zlogin", "xinitrc"]) assert.equal(bot[name], "ok", name);
      // What it made at the top of the home folder stayed in its session: nothing new, not even an empty file, is in yours (but the
      // empty folders a bot's session hides the GPG keys and AWS sign-in with, #166).
      assert.deepEqual(readdirSync(l.home).toSorted(), [...before, ".aws", ".gnupg"].toSorted());
      assert.equal(readFileSync(path.join(l.home, ".gitconfig"), "utf8"), "mine\n");
      assert.equal(readFileSync(path.join(l.home, ".ssh", "known_hosts"), "utf8"), "host key\n");
      for (const dir of [l.repo, l.project]) assert.ok(!existsSync(hooks(dir)));
      // In the project a bot was made from, its own .git is the session's; the other repository's isn't.
      const project = l.tries(l.project, {
        projectHook: commands.projectHook,
        repoHook: commands.repoHook,
        sshRc: commands.sshRc,
      });
      assert.deepEqual(project, { projectHook: "ok", repoHook: "denied", sshRc: "denied" });
      // The owner's own session: as before this change, their repositories, ~/.ssh and these start-up files (`git config --global`,
      // `npm login`) as they were; only the shell's own start-up files are read-only there, as for every session.
      const own = l.tries(l.own, {
        repoHook: commands.repoHook,
        sshRc: commands.sshRc,
        gitconfig: commands.gitconfig,
        npmrc: commands.npmrc,
        bashrc: `echo x >> '${path.join(l.home, ".bashrc")}'`,
      });
      assert.deepEqual(own, { repoHook: "ok", sshRc: "ok", gitconfig: "ok", npmrc: "ok", bashrc: "denied" });
    }
  },
);

test("#167: where the home folder can't be emptied, the session starts and says so", needsBwrap, (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "reach-bw-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bwrap");
  const l = install(t);
  writeFileSync(
    bin,
    `#!/bin/sh\ncase "$*" in *"--tmpfs ${l.home} "*) exit 1 ;; esac\nexec ${(bwrap as { bwrap: string }).bwrap} "$@"\n`,
  );
  chmodSync(bin, 0o755);
  writeFileSync(l.wrapper, renderWrapper({ bwrap: bin, claude: path.join(l.root, "fake-claude"), plan: l.plan }));
  const result = l.run(l.alpha, "echo started");
  assert.equal(result.stdout, "started\n");
  assert.match(result.stderr, /top of your home folder couldn't be kept out of it/);
});

test(
  "#167: Claude's own sandbox holds a start-up file that doesn't exist yet, and the Access tab says when it isn't there",
  needsSandboxHost,
  async (t) => {
    const l = install(t);
    const { settings } = applyClaudeHardening({}, { plan: l.plan, botDir: l.project });
    const deny = (settings as { permissions: { deny: string[] } }).permissions.deny;
    for (const name of [".zlogin", ".bash_login", ".gitconfig", ".xinitrc"])
      assert.ok(deny.includes(`Edit(/${path.join(l.home, name)})`), name);
    assert.ok(deny.includes(`Edit(/${path.join(l.home, ".ssh")}/**)`));
    const kinbotHome = path.join(l.home, ".kinbot");
    const record = hardeningRecordFile(kinbotHome, l.project);
    assert.equal(await hardeningActive(kinbotHome, l.project), false, "no hardening yet");
    await syncClaudeHardening({ enabled: true, plan: l.plan, botDir: l.project, recordFile: record });
    assert.equal(await hardeningActive(kinbotHome, l.project), true);
    write(path.join(l.project, ".claude", "settings.local.json"), "not json");
    assert.equal(await hardeningActive(kinbotHome, l.project), false, "a file that isn't JSON has none");
    const facts = { supported: true, enabled: true, active: true, error: null };
    const view = (hardened: boolean) =>
      buildAccessView({
        plan: l.plan,
        bot: { slug: "p", workspaceRoot: l.project, adopted: true },
        isolation: facts,
        platform: "linux",
        vault: { logins: 0, tokens: 0 },
        executor: false,
        hardened,
      });
    assert.equal(view(false).hardening, "missing");
    assert.equal(view(true).hardening, "on");
  },
);

test(
  "#159: the PATH folders in your home are read-only for a bot; its own global installs go to its folder",
  needsBwrap,
  (t) => {
    for (const sh of shells(t)) {
      const l = install(t, sh);
      const bun = path.join(l.home, ".bun", "bin");
      const custom = path.join(l.home, "tools", "bin");
      const pnpm = path.join(l.home, ".local", "share", "pnpm");
      const real = path.join(l.home, ".bun", "install", "global", "node_modules", "x", "cli.js");
      write(path.join(bun, "bun"), "#!/bin/sh\n");
      write(real, "// x\n");
      symlinkSync(real, path.join(bun, "x"));
      write(path.join(custom, "git"), "#!/bin/sh\n");
      write(path.join(pnpm, "store", "v3", "index"), "");
      const PATH = `${custom}:${pnpm}:${l.PATH}`;
      const commands = {
        plantBun: `echo '#!/bin/sh' > '${path.join(bun, "git")}'`,
        replaceBun: `echo planted > '${path.join(bun, "bun")}'`,
        linkTarget: `echo planted > '${real}'`,
        plantCustom: `echo planted > '${path.join(custom, "tailscale")}'`,
        plantPnpm: `echo planted > '${path.join(pnpm, "git")}'`,
        pnpmStore: `echo ok > '${path.join(pnpm, "store", "v3", "new")}'`,
        bunCache: `mkdir -p '${path.join(l.home, ".bun", "install", "cache")}'`,
      };
      for (const cwd of [l.alpha, l.project]) {
        const bot = l.tries(cwd, commands, { PATH });
        for (const name of ["plantBun", "replaceBun", "linkTarget", "plantCustom", "plantPnpm"])
          assert.equal(bot[name], "denied", `${cwd} ${name}`);
        for (const name of ["pnpmStore", "bunCache"]) assert.equal(bot[name], "ok", `${cwd} ${name}`);
        const tools = path.join(cwd, ".bot", "tools");
        const said = l.run(
          cwd,
          'echo "$NPM_CONFIG_PREFIX|$CARGO_INSTALL_ROOT|$BUN_INSTALL_BIN|${PATH%%:*}"; touch "$NPM_CONFIG_PREFIX/bin/mine" && echo wrote',
          { PATH },
        ).stdout;
        assert.equal(said, `${tools}|${tools}|${tools}/bin|${tools}/bin\nwrote\n`);
      }
      assert.equal(readFileSync(path.join(bun, "bun"), "utf8"), "#!/bin/sh\n");
      const own = l.tries(l.own, { plantBun: commands.plantBun }, { PATH });
      assert.deepEqual(own, { plantBun: "ok" }, "the owner's own session");
      assert.equal(l.run(l.own, 'echo "${NPM_CONFIG_PREFIX:-none}"', { PATH }).stdout, "none\n");
      assert.ok(pathFolders(l.home, { PATH: `/usr/bin:relative:${custom}` }).includes(custom));
    }
  },
);

test("#159: npm installs a package globally inside a bot's session, into its own folder", needsBwrap, (t) => {
  const npm = spawnSync("sh", ["-c", "command -v npm"], { encoding: "utf8" }).stdout.trim();
  if (!npm) return t.skip("npm isn't installed here");
  const l = install(t);
  const pkg = path.join(l.root, "pkg");
  write(
    path.join(pkg, "package.json"),
    JSON.stringify({ name: "reach-tool", version: "1.0.0", bin: { "reach-tool": "cli.js" } }),
  );
  write(path.join(pkg, "cli.js"), "#!/usr/bin/env node\nconsole.log('reach-tool ran')\n");
  // npm's own install is read-only for the bot when it is on its PATH in the home folder; here it is wherever the test runs.
  const out = l.run(
    l.alpha,
    `npm install --global --offline --no-audit --no-fund --cache '${path.join(l.alpha, ".npm-cache")}' '${pkg}' >/dev/null 2>&1 && reach-tool`,
  ).stdout;
  assert.equal(out, "reach-tool ran\n");
  assert.ok(existsSync(path.join(l.alpha, ".bot", "tools", "bin", "reach-tool")));
});

test(
  "#164: the rest of the browser and Electron profiles read empty in a bot's session, and stay in yours",
  needsBwrap,
  (t) => {
    for (const sh of shells(t)) {
      const l = install(t, sh);
      const config = path.join(l.home, ".config");
      const profiles = {
        // A Firefox-style browser not on the list: Thunderbird, and one in a Flatpak's home.
        thunderbird: [
          path.join(l.home, ".thunderbird", "profiles.ini"),
          path.join(l.home, ".thunderbird", "a.default", "cookies.sqlite"),
        ],
        flatpakMozilla: [
          path.join(l.home, ".var", "app", "org.example.Fox", ".foxy", "profiles.ini"),
          path.join(l.home, ".var", "app", "org.example.Fox", ".foxy", "p", "logins.json"),
        ],
        // Firefox's newer place, in ~/.config.
        xdgFirefox: [
          path.join(config, "mozilla", "firefox", "profiles.ini"),
          path.join(config, "mozilla", "firefox", "p", "key4.db"),
        ],
        // An Electron app inside a Flatpak.
        flatpakElectron: [
          path.join(l.home, ".var", "app", "com.example.Chat", "config", "Chat", "Cookies"),
          path.join(l.home, ".var", "app", "com.example.Chat", "config", "Chat", "Local State"),
        ],
        // A profile one folder deeper than ~/.config/<app>/.
        deeper: [path.join(config, "Vendor", "App", "Local State"), path.join(config, "Vendor", "App", "Login Data")],
        // The other files of a Chromium-style profile right in ~/.config.
        rest: [path.join(config, "chat-app", "Cookies"), path.join(config, "chat-app", "Preferences")],
      };
      for (const files of Object.values(profiles)) for (const file of files) write(file);
      const plain = path.join(config, "tool", "config.toml");
      write(plain);
      const files = Object.values(profiles).flat();
      for (const cwd of [l.alpha, l.project]) {
        const read = l.reads(cwd, [...files, plain]);
        for (const file of files) assert.equal(read[file], "", `${cwd}: ${file}`);
        assert.equal(read[plain], SECRET, "a tool's own config");
      }
      const own = l.reads(l.own, files);
      for (const file of files.filter((one) => !one.endsWith("Cookies")))
        assert.equal(own[file], SECRET, `yours: ${file}`);
    }
  },
);

test(
  "#167: git commits in a worktree of a project a bot was made from, with the SSH agent and ~/.gnupg there",
  needsBwrap,
  async (t) => {
    for (const sh of shells(t)) {
      const l = install(t, sh);
      write(path.join(l.project, "a.txt"), "a\n");
      git(l.project, "add", "a.txt");
      git(l.project, "commit", "-qm", "a");
      const tree = path.join(l.home, ".t3", "worktrees", "project", "w1");
      git(l.project, "worktree", "add", "-q", tree);
      mkdirSync(path.join(l.home, ".gnupg"), { recursive: true });
      await writeOwnerRepos(l.plan, [l.project, l.repo]);
      const agent = await socket(t, path.join(l.runtime, "gcr", "ssh"));
      const bin = found("git")!;
      const commit = `echo b > b.txt && '${bin}' -c user.name=b -c user.email=b@x add b.txt && '${bin}' -c user.name=b -c user.email=b@x commit -qm b`;
      const bot = l.tries(tree, { commit, repoHook: `echo planted > '${hooks(l.repo)}'` }, { SSH_AUTH_SOCK: agent });
      assert.deepEqual(bot, { commit: "ok", repoHook: "denied" }, sh.name);
      assert.match(git(tree, "log", "--format=%s"), /^b\na\n$/);
    }
  },
);

test(
  "#167: the places the desktop, a shell and the version managers run from are read-only for a bot, and stay yours",
  needsBwrap,
  (t) => {
    for (const sh of shells(t)) {
      const l = install(t, sh);
      const share = path.join(l.home, ".local", "share");
      const node = path.join(l.home, ".nvm", "versions", "node", "v1", "bin", "node");
      const fnm = path.join(
        share,
        "fnm",
        "node-versions",
        "v1",
        "installation",
        "lib",
        "node_modules",
        "npm",
        "index.js",
      );
      write(node, "#!/bin/sh\necho node-ran\n");
      chmodSync(node, 0o755);
      write(fnm, "// npm\n");
      write(path.join(l.home, ".bash_aliases"), "mine\n");
      mkdirSync(path.join(l.home, ".bashrc.d"), { recursive: true });
      mkdirSync(share, { recursive: true });
      const commands = {
        launcher: `echo '[Desktop Entry]' > '${path.join(share, "applications", "org.gnome.Ptyxis.desktop")}'`,
        busService: `mkdir -p '${path.join(share, "dbus-1", "services")}' && echo x > '${path.join(share, "dbus-1", "services", "a.service")}'`,
        aliases: `echo planted >> '${path.join(l.home, ".bash_aliases")}'`,
        bashrcD: `echo planted > '${path.join(l.home, ".bashrc.d", "x.sh")}'`,
        nvmNode: `echo planted > '${node}'`,
        fnmNpm: `echo planted > '${fnm}'`,
        runsNode: `'${node}' | grep -q node-ran`,
      };
      for (const cwd of [l.alpha, l.project]) {
        const bot = l.tries(cwd, commands);
        for (const name of ["launcher", "busService", "aliases", "bashrcD", "nvmNode", "fnmNpm"])
          assert.equal(bot[name], "denied", `${sh.name} ${cwd} ${name}`);
        assert.equal(bot.runsNode, "ok", "a bot runs the programs it has");
      }
      // Made for the bots, empty; yours to write in your own session.
      assert.deepEqual(readdirSync(path.join(share, "applications")), []);
      const own = l.tries(l.own, { launcher: commands.launcher, aliases: commands.aliases, nvmNode: commands.nvmNode });
      assert.deepEqual(own, { launcher: "ok", aliases: "ok", nvmNode: "ok" });
    }
  },
);

test("#159: npm's prefix is left alone with nvm, and pnpm keeps its home and store", needsBwrap, (t) => {
  const l = install(t);
  const pnpmHome = path.join(l.home, ".local", "share", "pnpm");
  write(path.join(pnpmHome, "store", "v10", "index"), "");
  write(path.join(pnpmHome, "global", "5", "node_modules", "x", "index.js"), "// x\n");
  const env = { PNPM_HOME: pnpmHome, PATH: `${pnpmHome}:${l.PATH}` };
  const say = 'echo "${NPM_CONFIG_PREFIX:-none}|$PNPM_HOME|$CARGO_INSTALL_ROOT"';
  const tools = path.join(l.alpha, ".bot", "tools");
  assert.equal(l.run(l.alpha, say, env).stdout, `${tools}|${pnpmHome}|${tools}\n`);
  const bot = l.tries(
    l.alpha,
    {
      store: `echo ok > '${path.join(pnpmHome, "store", "v10", "new")}'`,
      global: `echo planted > '${path.join(pnpmHome, "global", "5", "node_modules", "x", "index.js")}'`,
    },
    env,
  );
  assert.deepEqual(bot, { store: "ok", global: "denied" });
  // nvm turns itself off when npm's prefix is set: with nvm there (or NVM_DIR), it isn't.
  assert.equal(l.run(l.alpha, say, { ...env, NVM_DIR: "/somewhere" }).stdout, `none|${pnpmHome}|${tools}\n`);
  write(path.join(l.home, ".nvm", "nvm.sh"), "");
  assert.equal(l.run(l.alpha, say, env).stdout, `none|${pnpmHome}|${tools}\n`);
});

test(
  "#159: a PATH folder with hundreds of links starts a bot's session, with where they lead locked",
  needsBwrap,
  (t) => {
    for (const sh of shells(t)) {
      const l = install(t, sh);
      const brew = path.join(l.home, ".linuxbrew");
      mkdirSync(path.join(brew, "bin"), { recursive: true });
      for (let i = 0; i < 300; i++) {
        const real = path.join(brew, "Cellar", `p${i}`, "1.0", "bin", `t${i}`);
        write(real, "#!/bin/sh\n");
        symlinkSync(real, path.join(brew, "bin", `t${i}`));
      }
      // And a folder whose links lead all over the home folder: nothing narrower than it holds them, so they stay as they are, and it says so.
      const scattered = path.join(l.home, "links");
      mkdirSync(scattered, { recursive: true });
      for (let i = 0; i < 250; i++) {
        const real = path.join(l.home, `s${i}`, "tool");
        write(real, "#!/bin/sh\n");
        symlinkSync(real, path.join(scattered, `t${i}`));
      }
      const commands = {
        cellar: `echo planted > '${path.join(brew, "Cellar", "p7", "1.0", "bin", "t7")}'`,
        newPkg: `mkdir '${path.join(brew, "Cellar", "evil")}'`,
        bin: `echo planted > '${path.join(brew, "bin", "git")}'`,
      };
      const result = l.run(
        l.alpha,
        Object.entries(commands)
          .map(
            ([name, command]) =>
              `if ( ${command} ) 2>/dev/null; then echo '${name}=ok'; else echo '${name}=denied'; fi`,
          )
          .join("\n"),
        { PATH: `${path.join(brew, "bin")}:${scattered}:${l.PATH}` },
      );
      assert.equal(result.stdout, "cellar=denied\nnewPkg=denied\nbin=denied\n");
      assert.match(result.stderr, /250 programs in .*links lead elsewhere in your home folder/);
    }
  },
);

// (#166) A bot's session doesn't read the owner's GPG keys and AWS sign-in, and still reads `~/.ssh`. With real bubblewrap and a HOME
// made for the test (never the real one): the folders themselves, through links, made after the session started, where the environment
// says they are instead, and gpg-agent's sockets. The owner's own session through the same wrapper keeps all of it.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  applyClaudeHardening,
  bwrapStatus,
  installWrapper,
  isolationPlan,
  ownerCredentials,
  renderWrapper,
  writeBotWorktrees,
  type IsolationPaths,
} from "./isolation.mts";
import { later } from "./test-cleanup.mts";
import { needsSandboxHost } from "./test-platform.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && (bwrap.ok ? "" : bwrap.reason) };
const SECRET = "OWNER-SECRET-166";

function write(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "gc.auto=0", ...args], {
    cwd,
    stdio: "pipe",
  });
const cat = (files: string[]) => `cat ${files.map((file) => `'${file}'`).join(" ")} 2>/dev/null; true`;

/** A temp HOME with a bot `alpha`, a project a bot was made from, a folder of the owner's, and their SSH key. */
function install(t: TestContext, paths: Partial<IsolationPaths> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "cred-"));
  later(t, () => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const l = {
    root,
    home,
    runtime: path.join(root, "run"),
    alpha: path.join(kinbotHome, "bots", "alpha"),
    project: path.join(root, "project"),
    own: path.join(root, "own"),
    gnupg: path.join(home, ".gnupg"),
    aws: path.join(home, ".aws"),
    dotfiles: path.join(home, "dotfiles"),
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
    ...paths,
  });
  for (const dir of [...plan.required, l.alpha, l.project, l.own, l.runtime]) mkdirSync(dir, { recursive: true });
  write(path.join(home, ".ssh", "id_ed25519"), "ssh-key");
  const fake = path.join(root, "fake-claude");
  const writeWrapper = () =>
    installWrapper({
      binDir: path.join(kinbotHome, "bin"),
      script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: fake, plan }),
    });
  const wrapper = writeWrapper();
  /** Runs `script` (sh) in a session the wrapper starts in `cwd`. */
  const run = (cwd: string, script: string, env: Record<string, string> = {}) => {
    writeFileSync(fake, `#!/bin/sh\n${script}\n`);
    chmodSync(fake, 0o755);
    return spawnSync(wrapper, [], { cwd, env: { PATH: process.env.PATH!, HOME: home, ...env }, encoding: "utf8" });
  };
  const says = (cwd: string, script: string, env?: Record<string, string>) => {
    const result = run(cwd, script, env);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return result.stdout;
  };
  /** The wrapper written again, as the gateway does when it starts. */
  const rewrite = () => void writeWrapper();
  return { ...l, plan, fake, wrapper, run, says, rewrite };
}

test("the GPG keys and the AWS sign-in are gone in a bot's session and a project's, ~/.ssh stays", needsBwrap, (t) => {
  const l = install(t);
  const files = [
    path.join(l.gnupg, "private-keys-v1.d", "key.key"),
    path.join(l.gnupg, ".hidden"),
    path.join(l.aws, "credentials"),
    path.join(l.aws, "sso", "cache", "token.json"),
  ];
  for (const file of files) write(file, SECRET);
  const probe = `${cat(files)}
ls -A '${l.gnupg}' '${l.aws}'
echo "ssh=$(cat "$HOME/.ssh/id_ed25519")"
mv '${l.aws}' '${l.aws}.old' 2>/dev/null && echo aws-renamed
rm -r '${l.gnupg}' 2>/dev/null && echo gnupg-removed
echo '[default]' > '${l.aws}/config' 2>/dev/null; true`;
  for (const cwd of [l.alpha, l.project]) {
    const seen = l.says(cwd, probe);
    assert.ok(!seen.includes(SECRET), `${cwd}: ${seen}`);
    assert.doesNotMatch(seen, /credentials|private-keys|renamed|removed/, cwd);
    assert.match(seen, /ssh=ssh-key/, "git over SSH keeps its keys");
  }
  for (const file of files) assert.equal(readFileSync(file, "utf8"), SECRET, "the real file is as it was");
  assert.ok(!existsSync(path.join(l.aws, "config")), "what a bot writes there never reaches the real folder");
  assert.equal(l.says(l.own, cat(files)), SECRET.repeat(4), "the owner's own session keeps them");
});

test("links: the folder itself, a file in it and a folder in it are hidden where they lead too", needsBwrap, (t) => {
  const l = install(t);
  const files = {
    aws: path.join(l.dotfiles, "aws", "credentials"),
    config: path.join(l.dotfiles, "gpg.conf"),
    key: path.join(l.dotfiles, "keys", "k.key"),
    deep: path.join(l.dotfiles, "deep.key"),
  };
  for (const file of Object.values(files)) write(file, SECRET);
  write(path.join(l.dotfiles, "bashrc"), "plain");
  symlinkSync(path.join(l.dotfiles, "aws"), l.aws);
  mkdirSync(path.join(l.gnupg, "private-keys-v1.d"), { recursive: true });
  symlinkSync(files.config, path.join(l.gnupg, "gpg.conf"));
  symlinkSync(path.join(l.dotfiles, "keys"), path.join(l.gnupg, "keys"));
  symlinkSync(files.deep, path.join(l.gnupg, "private-keys-v1.d", "deep.key"));
  // Links that would take everything with them hide nothing but themselves, and the session still starts.
  symlinkSync(l.home, path.join(l.gnupg, "home"));
  symlinkSync("/", path.join(l.gnupg, "root"));
  symlinkSync(path.join(l.dotfiles, "gone"), path.join(l.gnupg, "dangling"));
  const probe = cat([...Object.values(files), path.join(l.aws, "credentials"), path.join(l.dotfiles, "bashrc")]);
  assert.equal(l.says(l.alpha, probe), "plain", "the rest of the dotfiles stays readable");
  assert.equal(l.says(l.own, probe), SECRET.repeat(5) + "plain");
});

test(
  "a folder that leads to the home folder stops a bot's session with a sentence, never the owner's",
  needsBwrap,
  (t) => {
    const l = install(t);
    symlinkSync(l.home, l.aws);
    const bot = l.run(l.alpha, "echo started");
    assert.equal(bot.status, 126);
    assert.match(bot.stderr, /can't be hidden from a bot/);
    assert.doesNotMatch(bot.stdout, /started/);
    assert.match(l.says(l.own, "echo started"), /started/);
  },
);

test(
  "a folder that isn't there yet, or is a link to nothing yet, stays out of a running session",
  needsBwrap,
  async (t) => {
    const l = install(t);
    mkdirSync(l.dotfiles);
    symlinkSync(path.join(l.dotfiles, "aws"), l.aws);
    assert.ok(!existsSync(l.gnupg) && !existsSync(l.aws));
    const ready = path.join(l.root, "ready");
    const go = path.join(l.root, "go");
    const files = [
      path.join(l.gnupg, "key"),
      path.join(l.aws, "credentials"),
      path.join(l.dotfiles, "aws", "credentials"),
    ];
    writeFileSync(
      l.fake,
      `#!/bin/sh\n: > '${ready}'\ni=0; while [ ! -e '${go}' ] && [ $i -lt 600 ]; do sleep 0.05; i=$((i+1)); done\n[ -e '${go}' ] && echo went\n${cat(files)}\n`,
    );
    chmodSync(l.fake, 0o755);
    const child = spawn(l.wrapper, [], { cwd: l.alpha, env: { PATH: process.env.PATH!, HOME: l.home } });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    const closed = new Promise((resolve) => child.once("close", resolve));
    for (let i = 0; i < 600 && !existsSync(ready); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    for (const file of files) write(file, SECRET);
    writeFileSync(go, "");
    await closed;
    assert.equal(out, "went\n");
  },
);

// What a bot does in one session that would leave the owner's credentials open to its next one. Without the fix, the second read them.
const UNDO: [
  string,
  (l: ReturnType<typeof install>) => { files: string[]; bot: string; env?: Record<string, string> },
][] = [
  [
    "a link of the folder itself replaced",
    (l) => {
      symlinkSync(path.join(l.dotfiles, "aws"), l.aws);
      return {
        files: [path.join(l.dotfiles, "aws", "credentials"), path.join(l.home, "d2", "aws", "credentials")],
        bot: `rm '${l.aws}' && mkdir '${l.aws}'; mv '${l.dotfiles}' '${l.home}/d2'`,
      };
    },
  ],
  [
    "the folder above what a link in it leads to",
    (l) => {
      mkdirSync(l.aws);
      symlinkSync(path.join(l.dotfiles, "aws", "credentials"), path.join(l.aws, "credentials"));
      return {
        files: [path.join(l.dotfiles, "aws", "credentials"), path.join(l.home, "d2", "aws", "credentials")],
        bot: `mv '${l.dotfiles}' '${l.home}/d2'; mv '${l.dotfiles}/aws' '${l.dotfiles}/aws2'`,
      };
    },
  ],
  [
    "the folder above a GNUPGHOME only T3's environment names",
    (l) => ({
      files: [path.join(l.home, "keys", "gpg", "key"), path.join(l.home, "k2", "gpg", "key")],
      bot: `mv '${l.home}/keys' '${l.home}/k2'`,
      env: { GNUPGHOME: path.join(l.home, "keys", "gpg") },
    }),
  ],
];
for (const [name, plant] of UNDO)
  test(`what a bot can't undo for its next session: ${name}`, needsBwrap, (t) => {
    const l = install(t);
    const { files, bot, env } = plant(l);
    write(files[0]!, SECRET);
    l.rewrite(); // after the link is there
    l.says(l.alpha, `${bot}\ntrue`, env);
    assert.equal(l.says(l.alpha, cat(files), env), "");
    assert.equal(l.says(l.own, cat(files), env), SECRET, "the owner's session still reads it");
  });

test("a folder above the credentials that became a link stops nobody's session", needsBwrap, (t) => {
  const l = install(t);
  const file = path.join(l.dotfiles, "aws", "credentials");
  write(file, SECRET);
  symlinkSync(path.join(l.dotfiles, "aws"), l.aws);
  l.rewrite();
  renameSync(l.dotfiles, path.join(l.home, "moved"));
  symlinkSync(path.join(l.home, "moved"), l.dotfiles);
  assert.equal(l.says(l.own, cat([file])), SECRET);
  assert.equal(l.says(l.alpha, cat([file, path.join(l.home, "moved", "aws", "credentials")])), "");
});

test("links to another bot's folder or to ~/.ssh: the session starts and ~/.ssh stays", needsBwrap, (t) => {
  const l = install(t);
  const sibling = path.join(l.home, ".kinbot", "bots", "beta", "f");
  write(sibling, SECRET);
  mkdirSync(l.aws);
  mkdirSync(l.gnupg);
  symlinkSync(sibling, path.join(l.aws, "f"));
  symlinkSync(path.dirname(sibling), path.join(l.aws, "dir"));
  symlinkSync(path.join(l.home, ".ssh"), path.join(l.gnupg, "s"));
  const probe = cat([sibling, path.join(l.home, ".ssh", "id_ed25519")]);
  assert.equal(l.says(l.alpha, probe, { AWS_CONFIG_FILE: sibling }), "ssh-key");
  // In a project the other bots' folders are there, so the file is hidden as anywhere else.
  assert.equal(l.says(l.project, probe), "ssh-key");
  // A file in the bot's own folder is hidden too.
  const mine = path.join(l.alpha, "aws-config");
  write(mine, SECRET);
  assert.equal(l.says(l.alpha, cat([mine]), { AWS_CONFIG_FILE: mine }), "");
});

test("a file where a credentials folder should be reads empty", needsBwrap, (t) => {
  const l = install(t);
  write(l.aws, SECRET);
  write(l.gnupg, SECRET);
  assert.equal(l.says(l.alpha, cat([l.aws, l.gnupg])), "");
  assert.equal(l.says(l.own, cat([l.aws])), SECRET);
});

test(
  "a worktree of a project a bot was made from hides them too, by the gateway's list or its .git",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const secret = path.join(l.aws, "credentials");
    write(secret, SECRET);
    const tree = path.join(l.home, ".t3", "worktrees", "project", "wt");
    const others = path.join(l.home, ".t3", "worktrees", "own", "wt");
    for (const [repo, at] of [
      [l.project, tree],
      [l.own, others],
    ] as const) {
      git(repo, "init", "-q", "-b", "main");
      git(repo, "commit", "-q", "--allow-empty", "-m", "first");
      git(repo, "worktree", "add", "-q", at, "-b", "wt");
    }
    mkdirSync(path.join(tree, "src"));
    const probe = `${cat([secret])}; echo x > "$PWD/here" && git status >/dev/null && echo works`;
    // Not listed yet: the .git file says whose it is.
    for (const cwd of [tree, path.join(tree, "src")]) assert.equal(l.says(cwd, probe), "works\n", cwd);
    assert.equal(l.says(others, probe), `${SECRET}works\n`, "a worktree of a project with no bot stays the owner's");
    // Listed: it holds whatever the .git file says.
    assert.deepEqual(
      await writeBotWorktrees(
        l.plan,
        new Map([
          [tree, l.project],
          [others, l.own],
          [l.home, l.project],
        ]),
      ),
      [`${tree}\tproject`],
    );
    rmSync(path.join(tree, ".git"));
    assert.equal(l.says(path.join(tree, "src"), cat([secret])), "");
    // One whose .git leads nowhere says why it runs as a bot's.
    const broken = path.join(l.home, ".t3", "worktrees", "broken");
    write(path.join(broken, ".git"), "gitdir: /nowhere\n");
    assert.match(l.run(broken, "true").stderr, /worktrees\/broken\/\.git leads to no repository/);
    // It is a project's session, not a bot's: the owner's other folders of bots are still there.
    assert.match(l.says(tree, `ls '${path.dirname(l.alpha)}'`), /alpha/);
  },
);

test("the folders are made for a bot's session only, for their owner alone", needsBwrap, (t) => {
  const l = install(t);
  l.says(l.own, "true");
  assert.ok(!existsSync(l.gnupg) && !existsSync(l.aws));
  l.says(l.alpha, "true");
  for (const dir of [l.gnupg, l.aws])
    assert.equal(spawnSync("stat", ["-c", "%a", dir], { encoding: "utf8" }).stdout.trim(), "700", dir);
});

test("where GNUPGHOME and AWS's variables say the credentials are instead", needsBwrap, (t) => {
  const l = install(t);
  const files = [
    path.join(l.home, "keys", "gnupg", "key"),
    path.join(l.home, "keys", "aws-credentials"),
    path.join(l.home, "keys", "aws-config"),
  ];
  for (const file of files) write(file, SECRET);
  const env = {
    GNUPGHOME: path.join(l.home, "keys", "gnupg"),
    AWS_SHARED_CREDENTIALS_FILE: files[1]!,
    AWS_CONFIG_FILE: "~/keys/aws-config",
  };
  const probe = cat([...files, path.join(l.home, ".ssh", "id_ed25519")]);
  // From T3's environment, which the wrapper runs in.
  assert.equal(l.says(l.alpha, probe, env), "ssh-key");
  assert.equal(l.says(l.own, probe, env), SECRET.repeat(3) + "ssh-key");
  // From the gateway's.
  const gateway = install(t, { credentials: ownerCredentials(l.home, env) });
  assert.equal(gateway.says(gateway.alpha, probe), "ssh-key");
  // A variable that names the whole home, or nothing there, hides nothing it shouldn't.
  for (const GNUPGHOME of [l.home, "/"]) {
    const refused = l.run(l.alpha, "true", { GNUPGHOME });
    assert.equal(refused.status, 126, refused.stderr);
  }
  l.says(l.alpha, "true", {
    GNUPGHOME: "/nowhere/gnupg",
    AWS_CONFIG_FILE: "/dev/null",
    AWS_SHARED_CREDENTIALS_FILE: "",
  });
});

test("gpg-agent's sockets are out of reach, but for the one SSH goes through", needsBwrap, async (t) => {
  const l = install(t);
  const dir = path.join(l.runtime, "gnupg");
  mkdirSync(path.join(dir, "d.x"), { recursive: true });
  const sockets = ["S.gpg-agent", "S.gpg-agent.extra", "S.keyboxd", "S.gpg-agent.ssh", "d.x/S.gpg-agent.ssh"];
  for (const name of sockets) {
    const server = net.createServer();
    later(t, () => server.close());
    await new Promise<void>((resolve) => server.listen(path.join(dir, name), resolve));
  }
  const probe = sockets.map((name) => `[ -S '${path.join(dir, name)}' ] && echo ${name}`).join("\n") + "\ntrue";
  const lines = (cwd: string, env = {}) => l.says(cwd, probe, env).split("\n").filter(Boolean);
  assert.deepEqual(lines(l.alpha), ["S.gpg-agent.ssh"]);
  assert.deepEqual(lines(l.alpha, { SSH_AUTH_SOCK: path.join(dir, "d.x", "S.gpg-agent.ssh") }), sockets.slice(3));
  // Only a socket for SSH comes back: the variable can't bring the signing one in.
  assert.deepEqual(lines(l.alpha, { SSH_AUTH_SOCK: path.join(dir, "S.gpg-agent") }), ["S.gpg-agent.ssh"]);
  assert.deepEqual(lines(l.own), sockets);
});

// The whole thing with a real key: `git commit -S` works for the owner, and for a bot it stops with gpg's own reason and no commit.
// `/run/user` is an empty folder of the test's (an outer bubblewrap), so gpg never meets the real agent.
const hasGpg = spawnSync("gpg", ["--version"]).status === 0;
/** Why the wrapper's bubblewrap can't start inside the test's own here, or "" when it can (GitHub's Ubuntu runners refuse it). */
const nesting = (): string => {
  if (!bwrap.ok) return bwrap.reason;
  const inner = ["--die-with-parent", "--dev-bind", "/", "/", "--unshare-pid", "--proc", "/proc", "--", "true"];
  const run = spawnSync(bwrap.bwrap, [...inner.slice(0, -1), bwrap.bwrap, ...inner], { encoding: "utf8" });
  return run.status === 0
    ? ""
    : `bubblewrap can't start inside another one here (${(run.stderr || `exit ${run.status}`).trim()})`;
};
test(
  "signing a commit with GPG works in the owner's session and fails clearly in a bot's",
  { skip: needsBwrap.skip || (!hasGpg && "gpg is not installed") || nesting() || false },
  (t) => {
    const runtimeDir = `/run/user/${process.getuid!()}`;
    const l = install(t, { runtimeDir });
    writeFileSync(
      l.fake,
      `#!/bin/sh
git init -q . && git -c user.name=t -c user.email=t@t.test commit -q --allow-empty -S -m signed; echo "commit=$?"
git log --format=%s 2>/dev/null
git -c user.name=t -c user.email=t@t.test commit -q --allow-empty --no-gpg-sign -m plain; echo "unsigned=$?"
`,
    );
    chmodSync(l.fake, 0o755);
    const script = `gpg --batch --quiet --passphrase '' --quick-gen-key 't <t@t.test>' default default never 2>&1 || exit 9
cd '${l.own}' && '${l.wrapper}' 2>&1; echo ------; cd '${l.alpha}' && '${l.wrapper}' 2>&1`;
    const result = spawnSync(
      (bwrap as { bwrap: string }).bwrap,
      // prettier-ignore
      ["--die-with-parent", "--dev-bind", "/", "/", "--tmpfs", "/run/user", "--dir", runtimeDir, "--unshare-pid", "--proc", "/proc", "--", "sh", "-c", script],
      { env: { PATH: process.env.PATH!, HOME: l.home }, encoding: "utf8" },
    );
    const [owner = "", bot = ""] = result.stdout.split("------");
    assert.match(owner, /commit=0\nsigned/, result.stdout + result.stderr);
    assert.match(bot, /gpg failed to sign the data/, bot);
    assert.match(bot, /commit=128\nunsigned=0/, bot);
  },
);

test("which folders and files hold the owner's credentials", needsSandboxHost, () => {
  const usual = ["/h/.gnupg", "/h/.aws"];
  assert.deepEqual(ownerCredentials("/h", {}), { dirs: usual, files: [] });
  assert.deepEqual(
    ownerCredentials("/h", {
      GNUPGHOME: "/k/gnupg/",
      AWS_SHARED_CREDENTIALS_FILE: "~/a/credentials",
      AWS_CONFIG_FILE: "/k/config",
    }),
    { dirs: [...usual, "/k/gnupg"], files: ["/h/a/credentials", "/k/config"] },
  );
  for (const GNUPGHOME of ["/", "/h", "/h/", "relative", ""])
    assert.deepEqual(ownerCredentials("/h", { GNUPGHOME }).dirs, usual, GNUPGHOME);
});

test("Claude's own sandbox and its tools are kept out of them too, and not out of ~/.ssh", needsSandboxHost, () => {
  const plan = isolationPlan({
    home: "/h",
    kinbotHome: "/h/.kb",
    botsRoot: "/h/.kb/bots",
    vaultFile: "/h/.kb/v",
    vaultKeyFile: "/h/.kb/k",
    credentials: ownerCredentials("/h", { AWS_CONFIG_FILE: "/k/config" }),
  });
  for (const privacy of [true, false]) {
    const { settings } = applyClaudeHardening({}, { plan, botDir: "/h/.kb/bots/a", privacy }) as { settings: any };
    const denyRead = settings.sandbox.filesystem.denyRead as string[];
    for (const file of ["/h/.gnupg", "/h/.aws", "/k/config"]) assert.ok(denyRead.includes(file), file);
    for (const rule of ["(//h/.gnupg/**)", "(//h/.aws/**)", "(//k/config)"])
      for (const tool of ["Read", "Edit"]) assert.ok(settings.permissions.deny.includes(tool + rule), tool + rule);
    assert.ok(!JSON.stringify(denyRead).includes(".ssh"));
    assert.ok(!settings.permissions.deny.some((rule: string) => rule.startsWith("Read(") && rule.includes(".ssh")));
  }
});

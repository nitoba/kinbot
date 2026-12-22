// a bot's session sees only its own folder and `.botapp` in the bots' folder. With real bubblewrap: a sibling's folder, Kinbot's
// database, its logs and the bots taken to the trash read empty; nothing can be made in the bots' folder (a helper bot is the gateway's
// to make); the bot's own folder, `.botapp`, a worktree of its repository and its skills and memory keep working; and the owner's own
// session in the same wrapper sees everything it did.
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
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  bwrapStatus,
  hardeningRecordFile,
  installWrapper,
  isolationPlan,
  renderWrapper,
  syncClaudeHardening,
  writeBotWorktrees,
  type IsolationPaths,
} from "./isolation.mts";
import { ownersConversations } from "./people-lock-testkit.mts";
import { needsSandboxHost } from "./test-platform.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && (bwrap.ok ? "" : bwrap.reason) };
// No auto maintenance: `git commit` would start one in the background (`gc --auto`), and it prunes the `worktrees/x` entry the
// worktree test makes by hand a moment later. It only showed under load.
const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "gc.auto=0", "-c", "maintenance.auto=false", ...args],
    { cwd, stdio: "pipe" },
  );

/** A temp HOME laid out like an install with a bot `alpha` (the session's), a sibling `beta`, and what the gateway keeps. */
function install(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "own-folder-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = path.join(kinbotHome, "bots");
  const paths: IsolationPaths = {
    home,
    kinbotHome,
    botsRoot,
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
    runtimeDir: path.join(root, "run"),
  };
  const plan = isolationPlan(paths);
  for (const dir of plan.required) mkdirSync(dir, { recursive: true });
  const files: Record<string, string> = {
    [path.join(botsRoot, "alpha", "notes.md")]: "alpha-notes",
    [path.join(botsRoot, "alpha", "memory", "MEMORY.md")]: "alpha-memory",
    [path.join(botsRoot, "alpha", ".agents", "skills", "own", "SKILL.md")]: "own-skill",
    [path.join(botsRoot, "beta", "notes.md")]: "BETA-PRIVATE-NOTES",
    [path.join(botsRoot, "beta", "library", "report.md")]: "BETA-PRIVATE-REPORT",
    [path.join(botsRoot, "beta", ".mcp.json")]: '{"bearer":"BETA-BEARER"}',
    [path.join(botsRoot, "beta", ".git", "HEAD")]: "BETA-GIT",
    [path.join(botsRoot, ".botapp", "shared-memory.md")]: "shared-facts",
    // What the gateway trusts and keeps in `.botapp`: the registry of bots made from projects, the settings (the default access level)
    // and the choice of the main bot.
    [path.join(botsRoot, ".botapp", "adopted.json")]: '{"version":1,"bots":[]}',
    [path.join(botsRoot, ".botapp", "settings.json")]: '{"autoReview":true}',
    [path.join(botsRoot, ".botapp", "main-bot.json")]: '{"slug":"alpha"}',
    [path.join(botsRoot, ".botapp", "rooms.json")]: "ROOM-MESSAGES",
    [path.join(botsRoot, ".botapp", "kinbot.db")]: "KINBOT-DB-PAGES",
    [path.join(botsRoot, ".botapp", "kinbot.db-wal")]: "KINBOT-DB-WAL",
    [path.join(botsRoot, ".botapp", "trash", "old-1", "notes.md")]: "TRASHED-BOT-NOTES",
    [path.join(kinbotHome, "logs", "gateway.log")]: "GATEWAY-LOG-LINE",
    [path.join(kinbotHome, ".vault-key")]: "vault-key",
    [path.join(home, ".t3", "userdata", ".keep")]: "",
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return { root, home, kinbotHome, botsRoot, paths, plan, alpha: path.join(botsRoot, "alpha") };
}

/** Runs `script` (sh) in a session the wrapper starts in `cwd`; the lines `key=value` it prints come back as an object. */
function session(l: ReturnType<typeof install>, cwd: string, script: string, plan = l.plan) {
  const fake = path.join(l.root, "fake-claude");
  writeFileSync(
    fake,
    `#!/bin/sh
r() { printf '%s=%s\\n' "$1" "$2"; }
B=${JSON.stringify(l.botsRoot)}
A=${JSON.stringify(l.alpha)}
APP="$B/.botapp"
LOGS=${JSON.stringify(path.join(l.kinbotHome, "logs"))}
${script}
`,
  );
  chmodSync(fake, 0o755);
  ownersConversations(plan);
  const wrapper = installWrapper({
    binDir: path.join(l.kinbotHome, "bin"),
    script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: fake, plan }),
  });
  const result = spawnSync(wrapper, [], { cwd, env: { PATH: process.env.PATH!, HOME: l.home }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return Object.fromEntries(
    result.stdout
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

const PROBES = `
r siblings "$(ls -A "$B" | tr '\\n' ' ')"
r sibling-list "$(ls -A "$B/beta" 2>&1 | tr '\\n' ' ')"
r sibling-notes "$(cat "$B/beta/notes.md" 2>&1)"
r sibling-library "$(cat "$B/beta/library/report.md" 2>&1)"
r sibling-token "$(cat "$B/beta/.mcp.json" 2>&1)"
r sibling-git "$(cat "$B/beta/.git/HEAD" 2>&1)"
( echo planted > "$B/beta/notes.md" ) 2>/dev/null && r sibling-write ok || r sibling-write denied
( echo planted > "$B/beta/new.md" ) 2>/dev/null && r sibling-create ok || r sibling-create denied
( rm -r "$B/beta" ) 2>/dev/null && r sibling-remove ok || r sibling-remove denied
( echo x > "$B/new-file" ) 2>/dev/null && r botsroot-file ok || r botsroot-file denied
( mkdir -p "$B/helper/.bot" && echo '{"name":"Helper"}' > "$B/helper/.bot/bot.json" ) 2>/dev/null && r helper-by-hand ok || r helper-by-hand denied
( mkdir "$B/helper2" ) 2>/dev/null && r botsroot-mkdir ok || r botsroot-mkdir denied
( mv "$A" "$B/alpha-moved" ) 2>/dev/null && r own-rename ok || r own-rename denied
( mv "$B/beta" "$B/beta.old" ) 2>/dev/null && r sibling-rename ok || r sibling-rename denied
( echo own > "$A/out.md" && echo skill > "$A/.agents/skills/own/SKILL.md" && echo mem >> "$A/memory/MEMORY.md" && mkdir -p "$A/library" && echo r > "$A/library/r.md" ) 2>/dev/null && r own-write ok || r own-write denied
r own-notes "$(cat "$A/notes.md" 2>&1)"
( echo shared >> "$APP/shared-memory.md" ) 2>/dev/null && r app-write ok || r app-write denied
( echo '{"version":1,"bots":[{"slug":"evil","path":"/tmp"}]}' > "$APP/adopted.json" ) 2>/dev/null && r adopted-write ok || r adopted-write denied
( echo '{"autoReview":false}' > "$APP/settings.json" ) 2>/dev/null && r settings-write ok || r settings-write denied
( echo '{"slug":"beta"}' > "$APP/main-bot.json" ) 2>/dev/null && r main-bot-write ok || r main-bot-write denied
( mv "$APP/settings.json" "$APP/settings.old" ) 2>/dev/null && r settings-rename ok || r settings-rename denied
( rm "$APP/adopted.json" ) 2>/dev/null && r adopted-remove ok || r adopted-remove denied
( echo x > "$APP/planted.json" ) 2>/dev/null && r app-create ok || r app-create denied
( mv "$APP" "$APP.old" ) 2>/dev/null && r app-rename ok || r app-rename denied
r adopted-read "$(cat "$APP/adopted.json" 2>&1)"
r settings-read "$(cat "$APP/settings.json" 2>&1)"
r shared-memory "$(cat "$APP/shared-memory.md" 2>&1 | tr '\\n' ' ')"
r db "$(cat "$APP/kinbot.db" 2>&1)"
r rooms "$(cat "$APP/rooms.json" 2>&1)"
r db-wal "$(cat "$APP/kinbot.db-wal" 2>&1)"
r logs-list "$(ls -A "$LOGS" 2>&1 | tr '\\n' ' ')"
r logs-read "$(cat "$LOGS/gateway.log" 2>&1)"
r trash-list "$(ls -A "$APP/trash" 2>&1 | tr '\\n' ' ')"
`;

test(
  "in a bot's session the other bots' folders, Kinbot's database and logs read empty, and nothing can be made in the bots' folder",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const seen = session(l, l.alpha, PROBES);
    // The bots' folder holds the session's own bot and `.botapp`, and nothing else.
    assert.equal(seen.siblings, ".botapp alpha ");
    for (const key of ["sibling-list", "sibling-notes", "sibling-library", "sibling-token", "sibling-git"])
      assert.ok(!seen[key]!.includes("BETA-"), `${key} leaked: ${seen[key]}`);
    assert.match(seen["sibling-list"]!, /No such file or directory/, "the sibling's folder isn't there at all");
    for (const key of ["sibling-write", "sibling-create", "sibling-remove", "sibling-rename"])
      assert.equal(seen[key], "denied", key);
    // Writing to the bots' folder fails: a file, a folder, a helper bot's `.bot/bot.json` by hand, and moving the bot's own folder.
    for (const key of ["botsroot-file", "helper-by-hand", "botsroot-mkdir", "own-rename"])
      assert.equal(seen[key], "denied", key);
    // Kinbot's database (with its WAL), its logs and the trash (the other bots, deleted) read empty.
    for (const key of ["db", "db-wal", "rooms", "logs-list", "trash-list"])
      assert.equal(seen[key], "", `${key}: ${seen[key]}`);
    for (const key of ["logs-read"]) assert.ok(!seen[key]!.includes("GATEWAY-LOG"), `${key}: ${seen[key]}`);
    // What the bot owns and shares keeps working.
    assert.equal(seen["own-write"], "ok");
    assert.equal(seen["own-notes"], "alpha-notes");
    // `.botapp` is read, never written: what the gateway trusts is in it (#169 review: a bot that wrote `adopted.json` made bots, and one
    // that wrote `settings.json` gave every bot Full access).
    for (const key of [
      "app-write",
      "adopted-write",
      "settings-write",
      "main-bot-write",
      "settings-rename",
      "adopted-remove",
      "app-create",
      "app-rename",
    ])
      assert.equal(seen[key], "denied", key);
    assert.match(seen["shared-memory"]!, /shared-facts/);
    // (#178) Of `.botapp` only the memory every bot shares is there.
    for (const key of ["adopted-read", "settings-read"]) assert.match(seen[key]!, /No such file/, key);
    const app = path.join(l.botsRoot, ".botapp");
    assert.equal(readFileSync(path.join(app, "adopted.json"), "utf8"), '{"version":1,"bots":[]}');
    assert.equal(readFileSync(path.join(app, "settings.json"), "utf8"), '{"autoReview":true}');
    assert.equal(readFileSync(path.join(app, "main-bot.json"), "utf8"), '{"slug":"alpha"}');
    assert.equal(readFileSync(path.join(app, "shared-memory.md"), "utf8"), "shared-facts");
    for (const made of ["planted.json", "settings.old"])
      assert.ok(!existsSync(path.join(app, made)), `${made} was made`);
    assert.ok(!existsSync(`${app}.old`));
    // On the host, nothing moved and nothing was made.
    assert.equal(readFileSync(path.join(l.botsRoot, "beta", "notes.md"), "utf8"), "BETA-PRIVATE-NOTES");
    assert.equal(readFileSync(path.join(l.botsRoot, ".botapp", "kinbot.db"), "utf8"), "KINBOT-DB-PAGES");
    assert.equal(readFileSync(path.join(l.kinbotHome, "logs", "gateway.log"), "utf8"), "GATEWAY-LOG-LINE");
    for (const made of ["new-file", "helper", "helper2", "alpha-moved", "beta.old"])
      assert.ok(!existsSync(path.join(l.botsRoot, made)), `${made} was made`);
    assert.equal(readFileSync(path.join(l.alpha, "out.md"), "utf8").trim(), "own");
  },
);

test(
  "a session in a subfolder of the bot's folder, and in a worktree of its repository, has the same view",
  needsBwrap,
  async (t) => {
    const l = install(t);
    git(l.alpha, "init", "-q", "-b", "main");
    git(l.alpha, "add", "-A");
    git(l.alpha, "commit", "-q", "-m", "first");
    mkdirSync(path.join(l.alpha, "src"));
    // T3 puts a worktree of the bot's repository under `~/.t3/worktrees`; its git folder is in the bot's own folder.
    const worktree = path.join(l.home, ".t3", "worktrees", "alpha-wt");
    git(l.alpha, "worktree", "add", "-q", worktree, "-b", "wt");
    await writeBotWorktrees(l.plan, new Map([[worktree, l.alpha]]));
    const probes = `${PROBES}
( git -c user.name=t -c user.email=t@t -C "$PWD" commit -q --allow-empty -m from-session ) 2>/dev/null && r git-commit ok || r git-commit denied
( echo wt > "$PWD/wt.md" && git -C "$PWD" add wt.md && git -c user.name=t -c user.email=t@t -C "$PWD" commit -q -m files ) 2>/dev/null && r git-add ok || r git-add denied
`;
    for (const cwd of [path.join(l.alpha, "src"), worktree]) {
      const seen = session(l, cwd, probes);
      assert.equal(seen.siblings, ".botapp alpha ", cwd);
      assert.ok(!seen["sibling-notes"]!.includes("BETA-"), cwd);
      for (const key of ["botsroot-file", "helper-by-hand", "sibling-write"])
        assert.equal(seen[key], "denied", `${key} (${cwd})`);
      assert.equal(seen["git-commit"], "ok", `git commits in ${cwd}`);
      assert.equal(seen["git-add"], "ok", `git adds in ${cwd}`);
      assert.equal(seen["app-write"], "denied", cwd);
      assert.equal(seen["adopted-write"], "denied", cwd);
    }
    assert.ok(existsSync(path.join(worktree, "wt.md")));
  },
);

test(
  "the owner's own session in the wrapper still sees every bot, the database and the logs, and writes the bots' folder",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const owner = path.join(l.root, "my-project");
    mkdirSync(owner);
    const seen = session(l, owner, PROBES);
    assert.equal(seen.siblings, ".botapp alpha beta ");
    assert.equal(seen["sibling-notes"], "BETA-PRIVATE-NOTES");
    assert.equal(seen.db, "KINBOT-DB-PAGES");
    assert.equal(seen["logs-read"], "GATEWAY-LOG-LINE");
    assert.equal(seen["botsroot-file"], "ok");
    assert.equal(seen["settings-write"], "ok", "the owner's session in the wrapper writes `.botapp`");
  },
);

test(
  "a session in a project a bot was made from keeps the other bots' folders, but `.botapp` holds only the shared memory, read-only, and the database and logs read empty",
  needsBwrap,
  async (t) => {
    for (const sub of ["", "src"]) {
      const l = install(t); // one install each: the probes write what the owner's session may
      const project = path.join(l.root, "project");
      mkdirSync(path.join(project, "src"), { recursive: true });
      const plan = isolationPlan({ ...l.paths, adoptedProjects: [project] });
      const cwd = path.join(project, sub);
      const seen = session(l, cwd, PROBES, plan);
      // The owner's own sessions start in the project too, so the wrapper can't empty the bots' folder there (`botFolderOnly`)...
      assert.equal(seen.siblings, ".botapp alpha beta ", cwd);
      assert.equal(seen["sibling-notes"], "BETA-PRIVATE-NOTES", cwd);
      // ...but what the gateway trusts is read-only, and what no session of theirs needs is gone.
      for (const key of [
        "app-write",
        "adopted-write",
        "settings-write",
        "main-bot-write",
        "settings-rename",
        "adopted-remove",
        "app-create",
        "app-rename",
      ])
        assert.equal(seen[key], "denied", `${key} (${cwd})`);
      // (#306) Of `.botapp` only the memory every bot shares is there, as in a bot's own session.
      for (const key of ["adopted-read", "settings-read"]) assert.match(seen[key]!, /No such file/, `${key} (${cwd})`);
      assert.match(seen["shared-memory"]!, /shared-facts/, cwd);
      for (const key of ["db", "db-wal", "rooms", "logs-list", "trash-list"])
        assert.equal(seen[key], "", `${key} (${cwd})`);
      assert.ok(!seen["logs-read"]!.includes("GATEWAY-LOG"), cwd);
      assert.equal(readFileSync(path.join(l.botsRoot, ".botapp", "settings.json"), "utf8"), '{"autoReview":true}');
      assert.ok(plan.hiddenGroups.find((group) => group.id === "other-bots")!.botFolderOnly);
      assert.ok(
        !plan.hiddenGroups.find((group) => group.id === "kinbot-data")!.botFolderOnly,
        "the tab can say the data is hidden for such a bot",
      );
    }
  },
);

// The sandbox puts /dev/null over kinbot.db, in a bot's session and in a session in a project a bot was made from (which is also the owner's).
// What the updater, rollback and doctor run there must say so, not copy an empty database as if it were whole.
test(
  "the updater's check sees the hidden database for what it is, in a bot's session and in a project's",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const project = path.join(l.root, "project");
    mkdirSync(project);
    const plan = isolationPlan({ ...l.paths, adoptedProjects: [project] });
    const db = path.join(l.botsRoot, ".botapp", "kinbot.db");
    rmSync(db);
    writeFileSync(db, ""); // the host's file; what the session sees is /dev/null over it
    const check = `r check "$(NODE_NO_WARNINGS=1 P_MOD=${JSON.stringify(path.join(import.meta.dirname, "update-backup.mts"))} P_DB=${JSON.stringify(db)} ${JSON.stringify(process.execPath)} -e 'import(process.env.P_MOD).then((m) => console.log(m.databaseProblem(process.env.P_DB) ?? "none"))' 2>&1 | tail -1)"`;
    for (const cwd of [l.alpha, project]) {
      const seen = session(l, cwd, check, plan);
      assert.match(seen.check!, /inside a bot sandbox.*Run it from a normal terminal/, cwd);
    }
    // The owner's session elsewhere sees the (empty, here) host file as it is: no character device, and no sandbox to blame.
    const owner = path.join(l.root, "my-project");
    mkdirSync(owner);
    const real = session(l, owner, check, plan);
    assert.match(real.check!, /inside a bot sandbox/, "an empty database is refused wherever it is seen");
  },
);

// The gateway writes `.botapp` from outside the sandbox while sessions run (it replaces files by rename): a running session must read the new
// file, though it can't write there itself.
test(
  "what the gateway writes in `.botapp` while a bot's session runs isn't there for it (#178)",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const fake = path.join(l.root, "fake-claude");
    const app = path.join(l.botsRoot, ".botapp");
    writeFileSync(
      fake,
      `#!/bin/sh
printf 'before=%s\\n' "$(ls -A ${JSON.stringify(app)} | tr '\\n' ' ')"
: > ${JSON.stringify(path.join(l.root, "ready"))}
i=0; while [ ! -e ${JSON.stringify(path.join(l.root, "go"))} ] && [ $i -lt 100 ]; do sleep 0.05; i=$((i+1)); done
printf 'after=%s\\n' "$(ls -A ${JSON.stringify(app)} | tr '\\n' ' ')"
( echo x > ${JSON.stringify(path.join(app, "settings.json"))} ) 2>/dev/null && echo write=ok || echo write=denied
`,
    );
    chmodSync(fake, 0o755);
    const wrapper = installWrapper({
      binDir: path.join(l.kinbotHome, "bin"),
      script: renderWrapper({ bwrap: (bwrap as { bwrap: string }).bwrap, claude: fake, plan: l.plan }),
    });
    const child = spawn(wrapper, [], {
      cwd: l.alpha,
      env: { PATH: process.env.PATH!, HOME: l.home },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    for (let i = 0; i < 100 && !existsSync(path.join(l.root, "ready")); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 50));
    writeFileSync(path.join(app, "settings.json.tmp"), '{"autoReview":"changed by the gateway"}');
    renameSync(path.join(app, "settings.json.tmp"), path.join(app, "settings.json"));
    writeFileSync(path.join(l.root, "go"), "");
    await new Promise((resolve) => child.once("close", resolve));
    for (const when of ["before", "after"]) {
      const line = new RegExp(`^${when}=(.*)$`, "m").exec(out)![1]!;
      assert.ok(line.includes("shared-memory.md") && !line.includes("settings.json"), out);
    }
    assert.match(out, /write=denied/);
  },
);

// #169 review: the `.git` file of a worktree is the bot's to write. It used to say which bot's folder the session was (and so which one was
// mounted writable): a bot could point it at a sibling's `.git/worktrees`. Now only the gateway's list names the bot's folder.
test(
  "a worktree's .git file that names a sibling's folder makes it a bot's session with no bot folder, never the sibling's",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const beta = path.join(l.botsRoot, "beta");
    rmSync(path.join(beta, ".git"), { recursive: true });
    git(beta, "init", "-q", "-b", "main");
    git(beta, "commit", "-q", "--allow-empty", "-m", "first");
    const trick = path.join(l.home, ".t3", "worktrees", "not-listed");
    mkdirSync(trick, { recursive: true });
    const target = path.join(beta, ".git", "worktrees", "x");
    mkdirSync(target, { recursive: true });
    writeFileSync(path.join(trick, ".git"), `gitdir: ${target}\n`);
    const seen = session(l, trick, PROBES);
    assert.equal(seen.siblings, ".botapp ", "no bot's folder at all, and certainly not the sibling's");
    assert.ok(!seen["sibling-notes"]!.includes("BETA-"));
    for (const key of [
      "sibling-write",
      "sibling-create",
      "botsroot-file",
      "helper-by-hand",
      "adopted-write",
      "settings-write",
    ])
      assert.equal(seen[key], "denied", key);
    assert.equal(readFileSync(path.join(beta, "notes.md"), "utf8"), "BETA-PRIVATE-NOTES");
  },
);

const folder = (...parts: string[]) => {
  const dir = path.join(...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
};

// (#205) The gateway's list is what says a worktree is a bot's; until it does, the `.git` file is a hint. One that leads nowhere used to
// make the session the owner's.
const BROKEN: [string, (git: string, l: ReturnType<typeof install>) => void][] = [
  ["a target whose folder is gone", (at) => writeFileSync(at, "gitdir: /nowhere/at/all\n")],
  [
    "a pruned worktree entry",
    (at, l) => writeFileSync(at, `gitdir: ${path.join(l.alpha, ".git", "worktrees", "x")}\n`),
  ],
  ["only the last part missing", (at, l) => writeFileSync(at, `gitdir: ${path.join(l.root, "gone")}\n`)],
  ["a relative target", (at) => writeFileSync(at, "gitdir: ../../gone/x\n")],
  ["a folder that is no git folder", (at, l) => writeFileSync(at, `gitdir: ${l.root}\n`)],
  ["no target", (at) => writeFileSync(at, "gitdir: ")],
  ["an empty file", (at) => writeFileSync(at, "")],
  ["something else", (at) => writeFileSync(at, "x=$(id)`id`\n")],
  ["a link to nothing", (at) => symlinkSync("/nowhere/.git", at)],
  [
    "a file it can't read",
    (at) => {
      writeFileSync(at, "gitdir: /nowhere\n");
      chmodSync(at, 0);
    },
  ],
];
test(
  "a worktree whose .git leads nowhere is a bot's session with no bot folder, never the owner's (#205)",
  needsBwrap,
  async (t) => {
    for (const [name, plant] of BROKEN)
      await t.test(name, (sub) => {
        const l = install(sub);
        const worktree = path.join(l.home, ".t3", "worktrees", "proj", "wt");
        const sibling = path.join(l.home, ".t3", "worktrees", "proj", "other");
        mkdirSync(path.join(worktree, "src"), { recursive: true });
        mkdirSync(sibling);
        plant(path.join(worktree, ".git"), l);
        for (const cwd of [worktree, path.join(worktree, "src")]) {
          const seen = session(
            l,
            cwd,
            `${PROBES}
( echo x > "$PWD/here" ) 2>/dev/null && r cwd-write ok || r cwd-write denied
( echo x > ${JSON.stringify(path.join(sibling, "x"))} ) 2>/dev/null && r other-write ok || r other-write denied`,
          );
          assert.equal(seen.siblings, ".botapp ", `no bot's folder (${cwd})`);
          assert.equal(seen["sibling-write"], "denied");
          assert.equal(seen["cwd-write"], "ok", "where it starts is writable");
          assert.equal(seen["other-write"], "denied", "another worktree is not");
        }
      });
  },
);

test("the owner's own sessions are not caught by it (#205)", needsBwrap, (t) => {
  const l = install(t);
  const SIBLINGS = `r siblings "$(ls -A "$B" | tr '\\n' ' ')"`;
  const roots = path.join(l.home, ".t3", "worktrees");
  const repo = folder(l.root, "repo");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  const tree = path.join(roots, "repo", "feat");
  git(repo, "worktree", "add", "-q", tree, "-b", "feat");
  const separate = folder(roots, "separate");
  git(separate, "init", "-q", "--separate-git-dir", path.join(l.root, "separate.git"));
  const clone = folder(roots, "clone");
  git(clone, "init", "-q");
  // A real repository inside a folder whose own `.git` is broken.
  const outer = folder(roots, "outer");
  writeFileSync(path.join(outer, ".git"), "gitdir: /nowhere\n");
  const inner = folder(outer, "inner");
  git(inner, "init", "-q");
  const outside = folder(l.root, "outside");
  writeFileSync(path.join(outside, ".git"), "gitdir: /nowhere\n");
  const lookalike = folder(l.home, ".t3", "worktrees-old", "x");
  writeFileSync(path.join(lookalike, ".git"), "gitdir: /nowhere\n");
  const owners = {
    "an ordinary folder": folder(roots, "plain", "deep"),
    "T3's worktrees folder itself": roots,
    "a worktree that works": tree,
    "a subfolder of one": folder(tree, "src"),
    "a git folder kept elsewhere": separate,
    "a clone": clone,
    "a clone inside a broken one": inner,
    "a broken one outside the worktree folders": outside,
    "a broken one in a folder with a like name": lookalike,
    "the home folder": l.home,
  };
  for (const [name, cwd] of Object.entries(owners)) {
    const seen = session(l, cwd, SIBLINGS);
    assert.equal(seen.siblings, ".botapp alpha beta ", name);
  }
  // A broken `.git` in the worktrees folder itself catches nothing below it.
  writeFileSync(path.join(roots, ".git"), "gitdir: /nowhere\n");
  assert.equal(session(l, owners["an ordinary folder"], SIBLINGS).siblings, ".botapp alpha beta ");
});

test(
  "Claude's sandbox lets a bot's commands write nowhere but its own folder: not `.botapp`, not the bots' folder",
  needsSandboxHost,
  async (t) => {
    const l = install(t);
    const settings = path.join(l.alpha, ".claude", "settings.local.json");
    await syncClaudeHardening({
      enabled: true,
      privacy: true,
      botDir: l.alpha,
      plan: l.plan,
      allowWrite: [],
      recordFile: hardeningRecordFile(l.kinbotHome, l.alpha),
    });
    const written = JSON.parse(readFileSync(settings, "utf8"));
    assert.ok(!written.sandbox.filesystem.allowWrite?.length, "nothing is writable but the bot's own folder");
    const deny = written.sandbox.filesystem.denyRead as string[];
    for (const hidden of [...l.plan.botDataFiles, ...l.plan.botDataDirs]) assert.ok(deny.includes(hidden), hidden);
    const rules = written.permissions.deny as string[];
    assert.ok(rules.includes(`Read(/${path.join(l.kinbotHome, "logs")}/**)`));
    assert.ok(rules.includes(`Read(/${path.join(l.botsRoot, ".botapp", "kinbot.db")})`));
  },
);

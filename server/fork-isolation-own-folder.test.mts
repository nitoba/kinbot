// fork (#169): a bot's session sees only its own folder and `.botapp` in the bots' folder. With real bubblewrap: a sibling's folder, Kinbot's
// database, its logs and the bots taken to the trash read empty; nothing can be made in the bots' folder (a helper bot is the gateway's
// to make); the bot's own folder, `.botapp`, a worktree of its repository and its skills and memory keep working; and the owner's own
// session in the same wrapper sees everything it did.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
} from "./fork-isolation.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && (bwrap.ok ? "" : bwrap.reason) };
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" });

/** A temp HOME laid out like an install with a bot `alpha` (the session's), a sibling `beta`, and what the gateway keeps. */
function install(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "fork-own-folder-"));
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
( echo shared >> "$APP/shared-memory.md" && echo x > "$APP/rooms.json" ) 2>/dev/null && r app-write ok || r app-write denied
r shared-memory "$(cat "$APP/shared-memory.md" 2>&1 | tr '\\n' ' ')"
r db "$(cat "$APP/kinbot.db" 2>&1)"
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
    for (const key of ["db", "db-wal", "logs-list", "trash-list"]) assert.equal(seen[key], "", `${key}: ${seen[key]}`);
    for (const key of ["logs-read"]) assert.ok(!seen[key]!.includes("GATEWAY-LOG"), `${key}: ${seen[key]}`);
    // What the bot owns and shares keeps working.
    assert.equal(seen["own-write"], "ok");
    assert.equal(seen["own-notes"], "alpha-notes");
    assert.equal(seen["app-write"], "ok");
    assert.match(seen["shared-memory"]!, /shared-facts/);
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
      assert.equal(seen["app-write"], "ok", cwd);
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
  },
);

test(
  "a bot made from a project is not a bot's session: the wrapper leaves the bots' folder as it is there",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const project = path.join(l.root, "project");
    mkdirSync(project);
    const plan = isolationPlan({ ...l.paths, adoptedProjects: [project] });
    const seen = session(l, project, PROBES, plan);
    // What the tab says for such a bot (`botFolderOnly`): its project's folder is the owner's too, so the wrapper can't tell the two apart.
    assert.equal(seen.siblings, ".botapp alpha beta ");
    assert.ok(plan.hiddenGroups.find((group) => group.id === "other-bots")!.botFolderOnly);
  },
);

test("Claude's sandbox lets a bot's commands write `.botapp`, not the bots' folder", async (t) => {
  const l = install(t);
  const settings = path.join(l.alpha, ".claude", "settings.local.json");
  await syncClaudeHardening({
    enabled: true,
    privacy: true,
    botDir: l.alpha,
    plan: l.plan,
    allowWrite: [l.plan.appDir],
    recordFile: hardeningRecordFile(l.kinbotHome, l.alpha),
  });
  const written = JSON.parse(readFileSync(settings, "utf8"));
  assert.deepEqual(written.sandbox.filesystem.allowWrite, [path.join(l.botsRoot, ".botapp")]);
  const deny = written.sandbox.filesystem.denyRead as string[];
  for (const hidden of [...l.plan.botDataFiles, ...l.plan.botDataDirs]) assert.ok(deny.includes(hidden), hidden);
  const rules = written.permissions.deny as string[];
  assert.ok(rules.includes(`Read(/${path.join(l.kinbotHome, "logs")}/**)`));
  assert.ok(rules.includes(`Read(/${path.join(l.botsRoot, ".botapp", "kinbot.db")})`));
});

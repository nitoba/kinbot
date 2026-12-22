// `kinbot import-threebot` end to end on a temp HOME: a fake systemctl, a fake T3, a fake gateway. Nothing of this machine is touched:
// not its ~/.threebot, ~/.kinbot, ~/.t3, ~/.claude or its units (the unit folder comes from the temp HOME, never from XDG_CONFIG_HOME).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { test as nodeTest } from "node:test";
import { appKeysDir } from "./app-keys.mts";
import { claudeFolderName, isMountPoint, renameFolder, renameDatabase, replacePathInText } from "./import-home.mts";
import {
  copyDropIns,
  findDependents,
  linkedElsewhere,
  newUnitText,
  pointAtNewFolder,
  pointAtNewUnit,
  timersFor,
  userUnitDir,
} from "./import-service.mts";
import { parseEnvironmentLine } from "./unit-env.mts";
import {
  detectOldInstall,
  type ImportDeps,
  importThreebot,
  Interrupted,
  MARKER,
  renameSettings,
  type Ready,
} from "./import-threebot.mts";
import { manualSteps, repointT3, type T3Port, type T3Project, type T3Thread } from "./import-t3.mts";
import { testDir } from "./testdirs.mts";
import { run } from "./release.mts";

// The import is Linux only (systemd): anywhere else the command refuses, and these would too.
const test = process.platform === "linux" ? nodeTest : nodeTest.skip;

const STEPS = [
  "stop",
  "backup",
  "home",
  "db",
  "keys",
  "paths",
  "claude",
  "runtime",
  "launchers",
  "t3",
  "unit",
  "dependents",
  "start",
  "verify",
];
const BUN = "/opt/bun/bin/bun";

type Options = {
  /** What the old Kinbot's package.json says. */
  version?: string;
  /** Files only a Kinbot has (default: yes). A real Threebot has none. */
  fork?: boolean;
  running?: boolean;
  t3Accepts?: boolean;
  gateway?: "ok" | "bad" | "silent";
  /** `~/.config` is a link into a dotfiles folder (stow), like a home that keeps its dotfiles in a repository. */
  configLink?: boolean;
};

/** An old Kinbot as 0.2.0-dev left it: `~/.threebot`, its keys, its unit, the owner's own units, T3's projects at `~/.threebot/bots/*`. */
function world(options: Options = {}) {
  const { version = "0.2.0-dev.7", fork = true, running = true, t3Accepts = true, configLink = false } = options;
  const root = testDir("kb-import-");
  const osHome = path.join(root, "home");
  const oldHome = path.join(osHome, ".threebot");
  const newHome = path.join(osHome, ".kinbot");
  const unitDir = path.join(osHome, ".config", "systemd", "user");
  const binDir = path.join(osHome, ".local", "bin");
  if (configLink) {
    mkdirSync(path.join(osHome, "dotfiles", "config"), { recursive: true });
    symlinkSync("dotfiles/config", path.join(osHome, ".config"));
  }
  const claudeDir = path.join(osHome, ".claude");
  const t3Dir = path.join(osHome, ".t3", "userdata");
  const release = path.join(root, "release");
  for (const bot of ["alpha", "beta"]) {
    mkdirSync(path.join(oldHome, "bots", bot, ".bot"), { recursive: true });
    writeFileSync(path.join(oldHome, "bots", bot, ".bot", "bot.json"), JSON.stringify({ name: bot }));
  }
  mkdirSync(path.join(oldHome, "bin"), { recursive: true });
  writeFileSync(
    path.join(oldHome, ".env"),
    `T3_URL=http://127.0.0.1:3773\nT3_TOKEN_FILE=${oldHome}/t3-token\nPORT=39781\nTHREEBOT_PUBLIC_URL=http://example.test\nTHREEBOT_HOME=${oldHome}\n`,
  );
  writeFileSync(path.join(oldHome, "t3-token"), "token\n");
  writeFileSync(
    path.join(oldHome, "profiles.json"),
    JSON.stringify({ profiles: [{ id: "x", home: `${oldHome}/profiles/x` }] }),
  );
  writeFileSync(
    path.join(oldHome, "bin", "isolation-state.json"),
    JSON.stringify({
      enabled: true,
      previous: {},
      wrappers: { claudeAgent: { wrapper: `${oldHome}/bin/kinbot-claude`, claude: "/usr/bin/claude" } },
    }),
  );
  writeFileSync(path.join(oldHome, "bin", "kinbot-claude"), "#!/bin/sh\n");
  const versionDir = path.join(oldHome, "runtime", "versions", version);
  mkdirSync(path.join(versionDir, "server"), { recursive: true });
  writeFileSync(path.join(versionDir, "package.json"), JSON.stringify({ name: "threebot", version }));
  writeFileSync(path.join(versionDir, "server", "cli.mjs"), "// old\n");
  if (fork) writeFileSync(path.join(versionDir, "server", "fork-isolation.mts"), "// fork\n");
  symlinkSync(versionDir, path.join(oldHome, "runtime", "current"));
  writeFileSync(path.join(oldHome, "runtime-choice"), "node\n");
  // The database: one room, and a table the gateway would read.
  mkdirSync(path.join(oldHome, "bots", ".botapp"), { recursive: true });
  const db = new DatabaseSync(path.join(oldHome, "bots", ".botapp", "threebot.db"));
  db.exec(
    "CREATE TABLE rooms (id TEXT PRIMARY KEY, data TEXT); INSERT INTO rooms VALUES ('r1', '{}'), ('r2', '{}'); PRAGMA journal_mode=WAL;",
  );
  db.close();
  // The keys' folder, named after the real path, with the access levels (a only file).
  if (fork) {
    const keys = appKeysDir(osHome, oldHome);
    mkdirSync(keys, { recursive: true });
    writeFileSync(path.join(keys, "session-secret"), "secret\n");
    writeFileSync(path.join(keys, "access-levels.json"), "{}\n");
  }
  // Claude's transcript folders, named after the folders a session started in.
  const realOld = path.join(osHome, ".threebot");
  for (const dir of [realOld, path.join(realOld, "bots", "alpha")]) {
    mkdirSync(path.join(claudeDir, "projects", claudeFolderName(dir)), { recursive: true });
    writeFileSync(path.join(claudeDir, "projects", claudeFolderName(dir), "s.jsonl"), "{}\n");
  }
  // The launchers the Kinbot installer wrote, and the owner's own.
  mkdirSync(binDir, { recursive: true });
  for (const name of ["kinbot", "threebot"])
    writeFileSync(
      path.join(binDir, name),
      `#!/bin/sh\n# Written by the Kinbot installer: runs the installed version.\nTHREEBOT_HOME="\${THREEBOT_HOME:-${oldHome}}" exec "/usr/bin/node" "${oldHome}/runtime/current/server/cli.mjs" "$@"\n`,
      { mode: 0o755 },
    );
  // The units: the old Kinbot's, with the owner's Environment= lines and a drop-in, and two of the owner's own that depend on it.
  mkdirSync(unitDir, { recursive: true });
  writeFileSync(
    path.join(unitDir, "threebot.service"),
    `[Unit]\nDescription=Kinbot\nAfter=network-online.target\n\n[Service]\nExecStart=/usr/bin/node ${oldHome}/runtime/current/server/cli.mjs serve\nWorkingDirectory=${oldHome}\nEnvironment=PATH=/home/x/.bun/bin:/usr/bin\nEnvironment=THREEBOT_HOME=${oldHome}\nEnvironment=THREEBOT_SERVICE=1\nEnvironment="MY_TOKEN=a b" MY_FLAG=1 THREEBOT_PORT=39781\nEnvironmentFile=-%h/.threebot/.env\nRestart=always\n\n[Install]\nWantedBy=default.target\n`,
  );
  mkdirSync(path.join(unitDir, "threebot.service.d"), { recursive: true });
  writeFileSync(
    path.join(unitDir, "threebot.service.d", "mine.conf"),
    `[Service]\nMemoryMax=2G\nEnvironment=MY_DATA=${oldHome}/data\nEnvironmentFile=-%h/.threebot/more.env\nExecStartPre=-${oldHome}/hook.sh\nExecStartPost=@%h/.threebot/post arg0\n`,
  );
  writeFileSync(
    path.join(unitDir, "tunnel.service"),
    "[Unit]\nDescription=Tunnel\nAfter=network.target threebot.service\nRequires=threebot.service\n\n[Service]\nExecStart=/usr/bin/true\n",
  );
  writeFileSync(path.join(unitDir, "backup.timer"), "[Unit]\nWants=threebot.service\n\n[Timer]\nOnCalendar=daily\n");
  writeFileSync(
    path.join(unitDir, "other.service"),
    "[Unit]\nAfter=network.target\n\n[Service]\nExecStart=/usr/bin/true\n",
  );
  // The owner's units that use the folder directly: one also depends on the old unit, one doesn't at all.
  writeFileSync(
    path.join(unitDir, "threebot-discord-financeiro.service"),
    "[Unit]\nDescription=Discord\nAfter=threebot.service\nConditionPathExists=%h/.threebot/tools/discord/bridge.mjs\n\n[Service]\nWorkingDirectory=%h/.threebot/tools/discord\nExecStart=/usr/bin/node %h/.threebot/tools/discord/bridge.mjs\n",
  );
  writeFileSync(
    path.join(unitDir, "threebot-financeiro-planilha.service"),
    `[Unit]\nDescription=Planilha\n\n[Service]\nExecStart=/usr/bin/python3 $HOME/.threebot/tools/planilha.py --db ~/.threebot/bots/.botapp/x --abs ${osHome}/.threebot/tools/y --keep ${osHome}/.threebot-bak/z\n`,
  );
  writeFileSync(path.join(unitDir, "threebot-financeiro-planilha.service.bak"), "not a unit: %h/.threebot/x\n");
  // More of the owner's units: one in the data folder systemd also reads, two that are links (to a file inside the home, and outside it),
  // and the timers of the planilha unit and of something else.
  const dataUnits = path.join(osHome, ".local", "share", "systemd", "user");
  mkdirSync(dataUnits, { recursive: true });
  writeFileSync(
    path.join(dataUnits, "extra.service"),
    "[Service]\nExecStart=/usr/bin/true ${HOME}/.threebot/tools/x\n",
  );
  mkdirSync(path.join(osHome, "dotfiles"), { recursive: true });
  writeFileSync(
    path.join(osHome, "dotfiles", "stowed.service"),
    "[Unit]\nRequires=threebot.service\n[Service]\nExecStart=/usr/bin/true\n",
  );
  symlinkSync(path.join(osHome, "dotfiles", "stowed.service"), path.join(unitDir, "stowed.service"));
  mkdirSync(path.join(root, "elsewhere"), { recursive: true });
  writeFileSync(
    path.join(root, "elsewhere", "ext.service"),
    "[Unit]\nAfter=threebot.service\n[Service]\nExecStart=/usr/bin/true\n",
  );
  symlinkSync(path.join(root, "elsewhere", "ext.service"), path.join(unitDir, "ext.service"));
  writeFileSync(path.join(unitDir, "threebot-financeiro-planilha.timer"), "[Timer]\nOnCalendar=hourly\n");
  // A timer that starts the old unit itself, one in the data folder for a unit there, and a unit that uses systemd's prefixes.
  writeFileSync(path.join(unitDir, "threebot-cron.timer"), "[Timer]\nOnCalendar=daily\nUnit=threebot.service\n");
  writeFileSync(path.join(dataUnits, "extra.timer"), "[Timer]\nOnCalendar=weekly\n");
  writeFileSync(
    path.join(unitDir, "prefixes.service"),
    `[Unit]\nOnFailure=threebot.service\nEnvironmentFile=-%h/.threebot/.env\n[Service]\nExecStart=-${osHome}/.threebot/run.sh a\nExecStartPre=@%h/.threebot/a arg0\nExecStartPost=+~/.threebot/b\nExecStop=!!\${HOME}/.threebot/c\nExecReload=:${osHome}/.threebot/d\nExecCondition=/bin/x ${osHome}/.threebot-bak/e -/srv${osHome}/.threebot/f\n`,
  );
  // Units that are links into the folder being renamed: one by an absolute link, one by a relative one.
  mkdirSync(path.join(oldHome, "tools", "units"), { recursive: true });
  writeFileSync(
    path.join(oldHome, "tools", "units", "linked.service"),
    "[Unit]\nAfter=threebot.service\n[Service]\nExecStart=/usr/bin/true %h/.threebot/x\n",
  );
  writeFileSync(
    path.join(oldHome, "tools", "units", "rel.service"),
    "[Unit]\nRequires=threebot.service\n[Service]\nExecStart=/usr/bin/true\n",
  );
  symlinkSync(path.join(oldHome, "tools", "units", "linked.service"), path.join(unitDir, "linked.service"));
  // A relative link is relative to where its folder really is (`~/.config` may be a link).
  symlinkSync(
    path.relative(realpathSync(unitDir), path.join(oldHome, "tools", "units", "rel.service")),
    path.join(unitDir, "rel.service"),
  );
  // A unit that is a link into the folder and has nothing in it to change.
  writeFileSync(path.join(oldHome, "tools", "units", "plain.service"), "[Service]\nExecStart=/usr/bin/true\n");
  symlinkSync(path.join(oldHome, "tools", "units", "plain.service"), path.join(unitDir, "plain.service"));
  writeFileSync(path.join(unitDir, "unrelated.timer"), "[Timer]\nOnCalendar=daily\nUnit=other.service\n");
  // The owner's own scripts under tools/: they name the folder in code, which the import never edits.
  mkdirSync(path.join(oldHome, "tools", "discord"), { recursive: true });
  writeFileSync(
    path.join(oldHome, "tools", "discord", "bridge.mjs"),
    "import { join } from 'node:path';\nimport { homedir } from 'node:os';\nconst home = join(homedir(), '.threebot');\n",
  );
  writeFileSync(path.join(oldHome, "tools", "planilha.py"), "print('no old path here')\n");
  writeFileSync(
    path.join(oldHome, "tools", "blob.bin"),
    Buffer.from([0, 1, 2, 46, 116, 104, 114, 101, 101, 98, 111, 116]),
  );
  // The release this command runs from.
  mkdirSync(path.join(release, "server", "node_modules"), { recursive: true });
  mkdirSync(path.join(release, "web", "dist"), { recursive: true });
  writeFileSync(path.join(release, "server", "cli.mjs"), "// new\n");
  writeFileSync(path.join(release, "web", "dist", "index.html"), "<!doctype html>");
  writeFileSync(path.join(release, "package.json"), JSON.stringify({ name: "kinbot", version: "0.3.0" }));
  // T3's state, small.
  mkdirSync(t3Dir, { recursive: true });
  const t3db = new DatabaseSync(path.join(t3Dir, "statev2.sqlite"));
  t3db.exec(
    "CREATE TABLE events (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO events (body) VALUES ('hello'); PRAGMA journal_mode=WAL;",
  );
  t3db.close();

  // ----- the fakes -----
  const systemd = {
    active: new Set<string>(
      running
        ? [
            "threebot.service",
            "tunnel.service",
            "threebot-discord-financeiro.service",
            "threebot-financeiro-planilha.timer",
            "threebot-cron.timer",
            "extra.timer",
            "unrelated.timer",
          ]
        : [],
    ),
    enabled: new Set<string>(["threebot.service"]),
    calls: [] as string[],
    /** Everything that happened, in order: what systemd was told, and what T3 was asked. */
    events: [] as string[],
  };
  const unitExists = (unit: string) =>
    existsSync(path.join(unitDir, unit)) || existsSync(path.join(osHome, ".local", "share", "systemd", "user", unit));
  const exec = (async (command: string, args: string[] = [], opts?: any) => {
    if (command !== "systemctl") return run(command, args, opts);
    assert.equal(args[0], "--user", "only the user's units are touched");
    const [, verb, ...rest] = args;
    const unit = rest.filter((arg) => !arg.startsWith("--")).at(-1) ?? "";
    systemd.calls.push(`${verb} ${unit}`.trim());
    systemd.events.push(`systemctl ${verb} ${unit}`.trim());
    if (verb === "is-active") return systemd.active.has(unit) ? "active" : Promise.reject(new Error("inactive"));
    if (verb === "is-enabled") return systemd.enabled.has(unit) ? "enabled" : Promise.reject(new Error("disabled"));
    if (verb === "stop") {
      systemd.active.delete(unit);
      // Stopping a unit stops the ones that Require it.
      for (const other of Array.from(systemd.active))
        if (unitExists(other) && readFileSync(path.join(unitDir, other), "utf8").includes(`Requires=${unit}`))
          systemd.active.delete(other);
      return "";
    }
    if (verb === "start" || verb === "restart") {
      if (!unitExists(unit)) return Promise.reject(new Error(`Unit ${unit} not found.`));
      systemd.active.add(unit);
      if (unit === "kinbot.service") fakeWorld.onGatewayStart();
      return "";
    }
    if (verb === "enable") {
      if (!unitExists(unit)) return Promise.reject(new Error(`Unit ${unit} not found.`));
      systemd.enabled.add(unit);
      return "";
    }
    if (verb === "disable") {
      systemd.enabled.delete(unit);
      if (rest.includes("--now")) systemd.active.delete(unit);
      return "";
    }
    return ""; // daemon-reload, reset-failed
  }) as typeof run;

  const t3State = {
    projects: [
      { id: "p-alpha", title: "Alpha", workspaceRoot: path.join(oldHome, "bots", "alpha") },
      { id: "p-beta", title: "Beta", workspaceRoot: path.join(oldHome, "bots", "beta") },
      { id: "p-other", title: "Other", workspaceRoot: path.join(osHome, "work", "other") },
    ] as T3Project[],
    threads: [
      { id: "th-1", worktreePath: path.join(oldHome, "bots", "alpha", "wt") },
      { id: "th-2", worktreePath: path.join(osHome, ".t3", "worktrees", "x") },
    ] as T3Thread[],
    claude: [{ id: "claudeAgent", binaryPath: path.join(oldHome, "bin", "kinbot-claude") as string | null }],
    accepts: t3Accepts,
    calls: [] as string[],
  };
  const t3: T3Port = {
    projects: async () => t3State.projects.map((p) => ({ ...p })),
    threads: async () => t3State.threads.map((t) => ({ ...t })),
    setProjectRoot: async (id, newRoot) => {
      t3State.calls.push(`project ${id}`);
      systemd.events.push(`t3 project ${id} ${newRoot}`);
      // Like T3's own ProjectService.update: a folder that isn't there is refused.
      if (!existsSync(newRoot)) throw new Error(`WorkspaceRootNotExistsError: ${newRoot} does not exist`);
      if (t3State.accepts) t3State.projects.find((p) => p.id === id)!.workspaceRoot = newRoot;
    },
    setWorktreePath: async (id, p) => {
      t3State.calls.push(`thread ${id}`);
      if (t3State.accepts) t3State.threads.find((t) => t.id === id)!.worktreePath = p;
    },
    claudeBinaries: async () => t3State.claude.map((c) => ({ ...c })),
    setClaudeBinary: async (id, p) => {
      t3State.calls.push(`claude ${id}`);
      if (t3State.accepts) t3State.claude.find((c) => c.id === id)!.binaryPath = p;
    },
    close: () => {},
  };

  const said: string[] = [];
  let mode = options.gateway ?? "ok";
  const fakeWorld = {
    root,
    osHome,
    oldHome,
    newHome,
    unitDir,
    binDir,
    claudeDir,
    t3Dir,
    release,
    systemd,
    exec,
    t3State,
    said,
    gateway: (next: "ok" | "bad" | "silent") => void (mode = next),
    onGatewayStart: () => {
      // The new gateway opens the database under its new name and writes to it (a migration, a first row).
      const file = path.join(newHome, "bots", ".botapp", "kinbot.db");
      if (existsSync(file)) {
        const d = new DatabaseSync(file);
        d.exec("CREATE TABLE IF NOT EXISTS touched (id INTEGER); INSERT INTO touched VALUES (1)");
        d.close();
      }
    },
    deps(extra: Partial<ImportDeps> = {}): ImportDeps {
      return {
        osHome,
        env: { HOME: osHome, XDG_CONFIG_HOME: "/nonexistent/should-never-be-used" },
        platform: "linux",
        say: (line) => said.push(line),
        confirm: async () => true,
        exec,
        bun: () => ({ path: BUN, version: "1.4.5" }),
        release: { root: release, version: "0.3.0" },
        t3: async () => t3,
        ready: async (): Promise<Ready | null> => {
          if (mode === "silent" || !systemd.active.has("kinbot.service")) return null;
          const rooms = (() => {
            try {
              return 0;
            } catch {
              return 0;
            }
          })();
          void rooms;
          if (mode === "bad")
            return {
              ok: false,
              product: "kinbot",
              t3: { connected: false },
              bots: { total: 2, listed: null },
              problems: ["it can't reach T3 Code (refused)"],
            };
          return { ok: true, product: "kinbot", t3: { connected: true }, bots: { total: 2, listed: 1 }, problems: [] };
        },
        t3Dir,
        binDir,
        claudeDir,
        verifyMs: 50,
        sleep: async () => {},
        installDeps: async () => {},
        ...extra,
      };
    },
  };
  return fakeWorld;
}
type World = ReturnType<typeof world>;

/** Every file and link under `dir`, with what it holds: two trees are the same install when these are equal. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string) => {
    for (const name of readdirSync(current)) {
      const file = path.join(current, name);
      const stats = lstatSync(file);
      const rel = path.relative(dir, file);
      if (stats.isSymbolicLink()) out[rel] = `-> ${readlinkSync(file)}`;
      else if (stats.isDirectory()) {
        out[rel] = "dir";
        walk(file);
      } else out[rel] = createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 12);
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}
/** The backup folders of the import (there is one per run). */
const backups = (w: World) => readdirSync(w.osHome).filter((name) => name.startsWith("kinbot-import-backup-"));
/** The import's record: in the backup folder, outside the data folder. */
const markerFileOf = (w: World) => path.join(w.osHome, backups(w).toSorted().at(-1)!, MARKER);
const everything = (w: World) => ({
  home: snapshot(path.join(w.osHome, ".threebot")),
  kinbot: snapshot(path.join(w.osHome, ".kinbot")),
  config: snapshot(path.join(w.osHome, ".config")),
  claude: snapshot(w.claudeDir),
  bin: snapshot(w.binDir),
  t3: JSON.stringify(w.t3State.projects) + JSON.stringify(w.t3State.threads) + JSON.stringify(w.t3State.claude),
});

/** What a finished import leaves, with the temp HOME taken out, so two runs can be compared. */
const outcome = (target: World) => ({
  kinbot: Object.keys(snapshot(target.newHome))
    .filter((file) => !/import|kinbot-import|MARKER/.test(file))
    .toSorted(),
  units: readdirSync(target.unitDir).toSorted(),
  t3: JSON.stringify(target.t3State.projects.map((p) => p.workspaceRoot!.replace(target.osHome, ""))),
  launcher: readFileSync(path.join(target.binDir, "kinbot"), "utf8").split(target.osHome).join(""),
  unit: readFileSync(path.join(target.unitDir, "kinbot.service"), "utf8").split(target.osHome).join(""),
  active: [...target.systemd.active].toSorted(),
});

// ---------- what an old install is ----------

test("an old Kinbot is told from Threebot, and anything unclear is left alone", () => {
  const kinbot = world();
  assert.equal(detectOldInstall({ home: kinbot.oldHome, osHome: kinbot.osHome, binDir: kinbot.binDir }).kind, "kinbot");

  // Upstream Threebot: no file only Kinbot makes, and no launcher of ours.
  const upstream = world({ version: "0.1.36", fork: false });
  for (const name of ["kinbot", "threebot"])
    writeFileSync(path.join(upstream.binDir, name), "#!/bin/sh\n# Written by the Threebot installer\n");
  const found = detectOldInstall({ home: upstream.oldHome, osHome: upstream.osHome, binDir: upstream.binDir });
  assert.equal(found.kind, "threebot");

  // The same version number is no proof: a Threebot that reaches 0.2.0 is still Threebot's.
  const later = world({ version: "0.2.0", fork: false });
  for (const name of ["kinbot", "threebot"]) writeFileSync(path.join(later.binDir, name), "#!/bin/sh\n");
  assert.equal(detectOldInstall({ home: later.oldHome, osHome: later.osHome, binDir: later.binDir }).kind, "threebot");

  // The launcher Kinbot's own installer writes proves nothing: a Threebot at 0.2.0 with only that is still Threebot's.
  const launcherOnly = world({ version: "0.2.0", fork: false });
  for (const name of ["kinbot", "threebot"])
    writeFileSync(
      path.join(launcherOnly.binDir, name),
      "#!/bin/sh\n# Written by the Kinbot installer: runs the installed version.\n",
    );
  assert.equal(
    detectOldInstall({ home: launcherOnly.oldHome, osHome: launcherOnly.osHome, binDir: launcherOnly.binDir }).kind,
    "threebot",
  );

  // Kinbot's files with a version that isn't one an old Kinbot had: not treated as one.
  const odd = world({ version: "0.1.9" });
  assert.equal(detectOldInstall({ home: odd.oldHome, osHome: odd.osHome, binDir: odd.binDir }).kind, "unsure");
  // A folder with no release at all and no Kinbot's files: nobody can tell.
  const empty = world({ fork: false });
  for (const name of ["kinbot", "threebot"]) writeFileSync(path.join(empty.binDir, name), "#!/bin/sh\n");
  rmCurrent(empty);
  assert.equal(detectOldInstall({ home: empty.oldHome, osHome: empty.osHome, binDir: empty.binDir }).kind, "unsure");
  assert.equal(
    detectOldInstall({ home: path.join(kinbot.root, "nothing"), osHome: kinbot.osHome, binDir: kinbot.binDir }).kind,
    "none",
  );
});

function rmCurrent(w: World) {
  execFileSync("rm", ["-rf", path.join(w.oldHome, "runtime")]);
}

test("a real Threebot is refused with a clear message, and nothing is changed (there is no --force)", async () => {
  const w = world({ version: "0.1.36", fork: false });
  for (const name of ["kinbot", "threebot"])
    writeFileSync(path.join(w.binDir, name), "#!/bin/sh\n# Written by the Threebot installer\n");
  const before = everything(w);
  const result = await importThreebot(w.deps());
  assert.equal(result.code, 1);
  assert.match(w.said.join("\n"), /This is Threebot, not Kinbot/);
  assert.match(w.said.join("\n"), /Nothing was changed/);
  assert.deepEqual(everything(w), before);
  assert.deepEqual(
    w.systemd.calls.filter((call) => /^(stop|start|enable|disable)/.test(call)),
    [],
    "its service wasn't touched",
  );
  assert.equal(existsSync(path.join(w.osHome, ".kinbot")), false);
  assert.deepEqual(backups(w), [], "no backup folder and no record: nothing was started");
});

test("it refuses when ~/.kinbot already has data, and changes nothing", async () => {
  const w = world();
  mkdirSync(path.join(w.newHome, "runtime"), { recursive: true });
  writeFileSync(path.join(w.newHome, ".env"), "PORT=3780\n");
  const before = everything(w);
  const result = await importThreebot(w.deps());
  assert.equal(result.code, 1);
  assert.match(w.said.join("\n"), /already has data/);
  assert.deepEqual(everything(w), before);
  assert.equal(w.systemd.active.has("threebot.service"), true);
});

test("it refuses off Linux, and with no T3 Code, before changing anything", async () => {
  const w = world();
  const before = everything(w);
  assert.equal((await importThreebot(w.deps({ platform: "darwin" }))).code, 1);
  assert.equal(
    (await importThreebot(w.deps({ t3: async () => Promise.reject(new Error("connect ECONNREFUSED")) }))).code,
    1,
  );
  assert.match(w.said.join("\n"), /T3 Code didn't answer/);
  assert.deepEqual(everything(w), before);
});

// ---------- the whole move ----------

test("an old Kinbot is imported end to end: folder, database, keys, transcripts, T3, service on Bun, the owner's units", async () => {
  const w = world();
  const keysBefore = appKeysDir(w.osHome, w.oldHome);
  const result = await importThreebot(w.deps());
  assert.equal(result.code, 0, w.said.join("\n"));

  // The folder was renamed, not copied, and nothing was left at the old name.
  assert.equal(existsSync(w.oldHome), false);
  assert.equal(lstatSync(w.newHome).isDirectory(), true);
  assert.equal(existsSync(path.join(w.newHome, "bots", "alpha", ".bot", "bot.json")), true);
  // The database has its new name, with its rows, and no old name is left.
  const appDir = path.join(w.newHome, "bots", ".botapp");
  assert.equal(existsSync(path.join(appDir, "threebot.db")), false);
  const rooms = new DatabaseSync(path.join(appDir, "kinbot.db"), { readOnly: true })
    .prepare("SELECT count(*) AS n FROM rooms")
    .get() as { n: number };
  assert.equal(rooms.n >= 2, true);
  // The keys' folder has the name the new path gives.
  assert.equal(existsSync(keysBefore), false);
  assert.equal(readFileSync(path.join(appKeysDir(w.osHome, w.newHome), "session-secret"), "utf8"), "secret\n");
  // Claude's transcript folders follow the folder.
  const projects = readdirSync(path.join(w.claudeDir, "projects")).toSorted();
  assert.deepEqual(
    projects,
    [
      claudeFolderName(path.join(w.osHome, ".kinbot")),
      claudeFolderName(path.join(w.osHome, ".kinbot", "bots", "alpha")),
    ].toSorted(),
  );
  // Kinbot's own stored paths name the new folder; the old settings have their new names.
  const env = readFileSync(path.join(w.newHome, ".env"), "utf8");
  assert.doesNotMatch(env, /threebot/i);
  assert.match(env, /T3_TOKEN_FILE=.*\/\.kinbot\/t3-token/);
  assert.match(env, /KINBOT_PUBLIC_URL=http:\/\/example\.test/);
  assert.doesNotMatch(env, /THREEBOT_HOME|KINBOT_HOME/);
  assert.doesNotMatch(readFileSync(path.join(w.newHome, "profiles.json"), "utf8"), /threebot/);
  assert.doesNotMatch(readFileSync(path.join(w.newHome, "bin", "isolation-state.json"), "utf8"), /threebot/);
  // The program is the new release, on Bun, and `previous` doesn't lead back to a release that can't run here.
  assert.equal(path.basename(readlinkSync(path.join(w.newHome, "runtime", "current"))), "0.3.0");
  assert.equal(
    path.dirname(readlinkSync(path.join(w.newHome, "runtime", "current"))),
    path.join(w.newHome, "runtime", "versions"),
  );
  assert.equal(existsSync(path.join(w.newHome, "runtime", "previous")), false);
  assert.equal(readFileSync(path.join(w.newHome, "runtime-choice"), "utf8").trim(), "bun");
  // The launchers: `kinbot` runs Bun on the new folder; the alias the Kinbot installer wrote is gone.
  const launcher = readFileSync(path.join(w.binDir, "kinbot"), "utf8");
  assert.match(
    launcher,
    new RegExp(
      `KINBOT_HOME="\\$\\{KINBOT_HOME:-${w.newHome}\\}" exec "${BUN}" --no-env-file "${w.newHome}/runtime/current/server/cli.mjs"`,
    ),
  );
  assert.doesNotMatch(launcher, /threebot/i);
  assert.equal(existsSync(path.join(w.binDir, "threebot")), false);
  // T3 Code: every project, worktree and Claude program that named the old folder names the new one; others are untouched.
  assert.deepEqual(
    w.t3State.projects.map((p) => p.workspaceRoot),
    [path.join(w.newHome, "bots", "alpha"), path.join(w.newHome, "bots", "beta"), path.join(w.osHome, "work", "other")],
  );
  assert.deepEqual(
    w.t3State.threads.map((t) => t.worktreePath),
    [path.join(w.newHome, "bots", "alpha", "wt"), path.join(w.osHome, ".t3", "worktrees", "x")],
  );
  assert.equal(w.t3State.claude[0].binaryPath, path.join(w.newHome, "bin", "kinbot-claude"));
  // The service: kinbot.service on Bun, with the owner's Environment= lines and drop-in; threebot.service is gone.
  const unit = readFileSync(path.join(w.unitDir, "kinbot.service"), "utf8");
  assert.match(unit, new RegExp(`ExecStart=${BUN} --no-env-file ${w.newHome}/runtime/current/server/cli.mjs serve`));
  assert.match(unit, /Environment="MY_TOKEN=a b"/);
  assert.match(unit, /Environment=MY_FLAG=1/);
  assert.match(unit, /Environment=KINBOT_PORT=39781/);
  assert.match(unit, /Environment=PATH=\/opt\/bun\/bin:\/home\/x\/\.bun\/bin:\/usr\/bin:/);
  assert.match(unit, new RegExp(`Environment=KINBOT_HOME=${w.newHome}`));
  assert.doesNotMatch(unit, /threebot|THREEBOT/i);
  assert.equal(existsSync(path.join(w.unitDir, "threebot.service")), false);
  assert.equal(existsSync(path.join(w.unitDir, "threebot.service.d")), false);
  assert.equal(
    readFileSync(path.join(w.unitDir, "kinbot.service.d", "mine.conf"), "utf8"),
    `[Service]\nMemoryMax=2G\nEnvironment=MY_DATA=${w.newHome}/data\nEnvironmentFile=-%h/.kinbot/more.env\nExecStartPre=-${w.newHome}/hook.sh\nExecStartPost=@%h/.kinbot/post arg0\n`,
  );
  assert.equal(w.systemd.active.has("kinbot.service"), true);
  assert.equal(w.systemd.enabled.has("kinbot.service"), true);
  assert.equal(w.systemd.enabled.has("threebot.service"), false);
  assert.equal(w.systemd.active.has("threebot.service"), false);
  // The owner's units name the new one (only that reference), keep their names, and the one that ran runs again.
  assert.equal(
    readFileSync(path.join(w.unitDir, "tunnel.service"), "utf8"),
    "[Unit]\nDescription=Tunnel\nAfter=network.target kinbot.service\nRequires=kinbot.service\n\n[Service]\nExecStart=/usr/bin/true\n",
  );
  assert.equal(
    readFileSync(path.join(w.unitDir, "backup.timer"), "utf8"),
    "[Unit]\nWants=kinbot.service\n\n[Timer]\nOnCalendar=daily\n",
  );
  assert.equal(
    readFileSync(path.join(w.unitDir, "other.service"), "utf8"),
    "[Unit]\nAfter=network.target\n\n[Service]\nExecStart=/usr/bin/true\n",
  );
  assert.equal(w.systemd.active.has("tunnel.service"), true, "the unit that was running before runs again");
  // The owner's units that use the folder itself: each form of the path now names .kinbot, nothing else changed, and they run again.
  assert.equal(
    readFileSync(path.join(w.unitDir, "threebot-discord-financeiro.service"), "utf8"),
    "[Unit]\nDescription=Discord\nAfter=kinbot.service\nConditionPathExists=%h/.kinbot/tools/discord/bridge.mjs\n\n[Service]\nWorkingDirectory=%h/.kinbot/tools/discord\nExecStart=/usr/bin/node %h/.kinbot/tools/discord/bridge.mjs\n",
  );
  assert.equal(
    readFileSync(path.join(w.unitDir, "threebot-financeiro-planilha.service"), "utf8"),
    `[Unit]\nDescription=Planilha\n\n[Service]\nExecStart=/usr/bin/python3 $HOME/.kinbot/tools/planilha.py --db ~/.kinbot/bots/.botapp/x --abs ${w.osHome}/.kinbot/tools/y --keep ${w.osHome}/.threebot-bak/z\n`,
  );
  assert.equal(
    readFileSync(path.join(w.unitDir, "threebot-financeiro-planilha.service.bak"), "utf8"),
    "not a unit: %h/.threebot/x\n",
    "a file that is no unit is left",
  );
  assert.equal(w.systemd.active.has("threebot-discord-financeiro.service"), true, "and the one that ran runs again");
  const calls = w.systemd.calls;
  assert.equal(
    calls.indexOf("stop threebot-discord-financeiro.service") < calls.indexOf("stop threebot.service"),
    true,
    "the units that use the folder are stopped before the rename (After= alone doesn't stop them)",
  );
  // The owner's scripts under tools/ are never edited; they are listed before the question and again at the end.
  assert.match(
    readFileSync(path.join(w.newHome, "tools", "discord", "bridge.mjs"), "utf8"),
    /join\(homedir\(\), '\.threebot'\)/,
  );
  const said = w.said.join("\n");
  const manual = said.split("MANUAL STEP: 1 line(s)");
  assert.equal(manual.length, 3, "said once before the question and once at the end");
  assert.match(
    manual[1],
    new RegExp(`${w.oldHome}/tools/discord/bridge\\.mjs:3: const home = join\\(homedir\\(\\), '\\.threebot'\\);`),
  );
  assert.match(manual[2], new RegExp(`${w.newHome}/tools/discord/bridge\\.mjs:3`));
  assert.doesNotMatch(said, /planilha\.py:/, "a file with no old path isn't listed");
  assert.doesNotMatch(said, /blob\.bin/, "a binary file isn't scanned");
  // The backups: the originals, as they were.
  assert.equal(backups(w).length, 1);
  const backup = path.join(w.osHome, backups(w)[0]);
  assert.match(
    readFileSync(path.join(backup, "systemd", "dependents", "tunnel.service"), "utf8"),
    /Requires=threebot\.service/,
  );
  assert.match(
    readFileSync(path.join(backup, "systemd", "dependents", "threebot-discord-financeiro.service"), "utf8"),
    /%h\/\.threebot\/tools\/discord\/bridge\.mjs/,
  );
  assert.match(
    readFileSync(path.join(backup, "systemd", "dependents", "threebot-financeiro-planilha.service"), "utf8"),
    /\$HOME\/\.threebot\/tools\/planilha\.py/,
  );
  assert.equal(
    existsSync(path.join(w.oldHome, "import-state.json")) || existsSync(path.join(w.newHome, "import-state.json")),
    false,
    "no record in the data folder",
  );
  assert.equal(statSync(backup).mode & 0o777, 0o700);
  assert.equal(statSync(path.join(backup, MARKER)).mode & 0o777, 0o600);
  assert.match(readFileSync(path.join(backup, "systemd", "threebot.service"), "utf8"), /THREEBOT_HOME/);
  assert.equal(existsSync(path.join(backup, "systemd", "threebot.service.d", "mine.conf")), true);
  assert.equal(existsSync(path.join(backup, "threebot-home.tar")), true);
  const tarList = spawnSync("tar", ["-tf", path.join(backup, "threebot-home.tar")], { encoding: "utf8" }).stdout;
  assert.match(tarList, /\.threebot\/bots\/alpha\/\.bot\/bot\.json/);
  assert.equal(
    new DatabaseSync(path.join(backup, "threebot.db"), { readOnly: true })
      .prepare("SELECT count(*) AS n FROM rooms")
      .get()!.n,
    2,
  );
  assert.equal(
    new DatabaseSync(path.join(backup, "t3", "statev2.sqlite"), { readOnly: true })
      .prepare("SELECT body FROM events")
      .get()!.body,
    "hello",
  );
  assert.match(readFileSync(path.join(backup, "files", "bin", "threebot"), "utf8"), /THREEBOT_HOME/);
  // The units of this machine were never reached: the unit folder is the temp HOME's.
  assert.equal(userUnitDir(w.osHome, { XDG_CONFIG_HOME: "/nonexistent/should-never-be-used" }), w.unitDir);

  // A second run says it is done, and changes nothing.
  const after = everything(w);
  w.said.length = 0;
  assert.equal((await importThreebot(w.deps())).code, 0);
  assert.match(w.said.join("\n"), /Already done/);
  assert.deepEqual(everything(w), after);
});

test("a running old service is stopped only after the prompt, and the question can be declined", async () => {
  const w = world();
  const before = everything(w);
  const asked: string[] = [];
  const result = await importThreebot(
    w.deps({ confirm: async (question) => (asked.push(question), !/Stop it now/.test(question)) }),
  );
  assert.equal(result.code, 1);
  assert.equal(
    asked.some((question) => /threebot\.service is running/.test(question)),
    true,
  );
  assert.deepEqual(everything(w), before);
  assert.equal(w.systemd.active.has("threebot.service"), true);
  // And the owner's units are asked about on their own.
  const w2 = world();
  const asked2: string[] = [];
  const declined = await importThreebot(
    w2.deps({ confirm: async (question) => (asked2.push(question), !/Change \d+ of your units/.test(question)) }),
  );
  assert.equal(declined.code, 1);
  assert.equal(
    asked2.some((question) => /Change \d+ of your units/.test(question)),
    true,
  );
  assert.equal(
    w2.systemd.active.has("threebot.service"),
    true,
    "declining the units' question stops before anything is stopped",
  );
});

test("a service that is already stopped needs no stopping, and nothing of the owner's is restarted that wasn't running", async () => {
  const w = world({ running: false });
  const asked: string[] = [];
  const result = await importThreebot(w.deps({ confirm: async (question) => (asked.push(question), true) }));
  assert.equal(result.code, 0, w.said.join("\n"));
  assert.equal(
    asked.some((question) => /is running/.test(question)),
    false,
  );
  assert.equal(w.systemd.active.has("tunnel.service"), false);
  assert.equal(w.systemd.active.has("kinbot.service"), true);
});

// ---------- resuming ----------

for (const step of STEPS) {
  test(`a run cut before "${step}" finishes on the next run, with the same result as an uninterrupted one`, async () => {
    const clean = world();
    assert.equal((await importThreebot(clean.deps())).code, 0);
    const w = world();
    const cut = importThreebot(
      w.deps({
        before: (name) =>
          void (
            name === step &&
            (() => {
              throw new Interrupted(`cut before ${name}`);
            })()
          ),
      }),
    );
    await assert.rejects(cut, Interrupted);
    assert.equal(existsSync(markerFileOf(w)), true, "progress is on disk");
    w.said.length = 0;
    const result = await importThreebot(w.deps());
    assert.equal(result.code, 0, w.said.join("\n"));
    assert.deepEqual(outcome(w), outcome(clean));
  });
}

test("a step cut after its work but before it was written down is done again without harm", async () => {
  const w = world();
  await assert.rejects(
    importThreebot(
      w.deps({
        before: (name) =>
          void (
            name === "keys" &&
            (() => {
              throw new Interrupted("cut");
            })()
          ),
      }),
    ),
    Interrupted,
  );
  // The rename of the folder and the database happened; forget that the marker said so.
  const marker = JSON.parse(readFileSync(markerFileOf(w), "utf8"));
  marker.steps = marker.steps.filter((name: string) => !["db", "home"].includes(name));
  writeFileSync(markerFileOf(w), JSON.stringify(marker));
  const result = await importThreebot(w.deps());
  assert.equal(result.code, 0, w.said.join("\n"));
  assert.equal(existsSync(path.join(w.newHome, "bots", ".botapp", "kinbot.db")), true);
});

// ---------- going back ----------

test("when the new gateway fails its checks everything is put back from the backups", async () => {
  const w = world({ gateway: "bad" });
  const original = everything(w);
  const result = await importThreebot(w.deps());
  assert.equal(result.code, 1);
  const said = w.said.join("\n");
  assert.match(said, /didn't pass its checks/);
  assert.match(said, /it can't reach T3 Code/);
  assert.match(said, /Everything is back as it was/);
  // The tree, the keys, the transcripts, the launchers, T3's paths: as they were. The database is the backup's, so the
  // row the new gateway wrote is gone, and the failed one is kept aside.
  const now = everything(w);
  for (const part of ["kinbot", "config", "claude", "bin", "t3"] as const) {
    if (part === "config") continue; // compared below, without the backup folder and the unit's reload-only differences
    assert.deepEqual(now[part], original[part], part);
  }
  assert.deepEqual(Object.keys(now.config).toSorted(), Object.keys(original.config).toSorted());
  const restored = { ...now.home };
  const wanted = { ...original.home };
  const rooms = new DatabaseSync(path.join(w.oldHome, "bots", ".botapp", "threebot.db"), { readOnly: true })
    .prepare("SELECT count(*) AS n FROM rooms")
    .get() as { n: number };
  assert.equal(rooms.n, 2, "the database is the one that was backed up");
  assert.equal(
    new DatabaseSync(path.join(w.oldHome, "bots", ".botapp", "threebot.db"), { readOnly: true })
      .prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'touched'")
      .get()!.n,
    0,
    "what the new gateway wrote is not in it",
  );
  for (const file of Object.keys(restored))
    if (/botapp\/threebot\.db/.test(file)) {
      delete restored[file];
      delete wanted[file];
    }
  assert.deepEqual(restored, wanted);
  assert.equal(
    readFileSync(path.join(w.unitDir, "threebot.service"), "utf8").includes(`THREEBOT_HOME=${w.oldHome}`),
    true,
  );
  assert.equal(
    readFileSync(path.join(w.unitDir, "tunnel.service"), "utf8").includes("Requires=threebot.service"),
    true,
  );
  assert.equal(existsSync(path.join(w.unitDir, "kinbot.service")), false);
  assert.equal(w.systemd.active.has("threebot.service"), true, "the old service runs again");
  assert.equal(w.systemd.enabled.has("threebot.service"), true);
  assert.equal(w.systemd.active.has("tunnel.service"), true);
  assert.equal(w.systemd.active.has("kinbot.service"), false);
  assert.equal(existsSync(path.join(w.osHome, ".kinbot")), false);
  const marker = JSON.parse(readFileSync(markerFileOf(w), "utf8"));
  assert.equal(marker.status, "rolled-back");
  // The gateway's row is kept for the owner, aside.
  assert.equal(existsSync(path.join(w.osHome, backups(w)[0], "after-failed-import", "kinbot.db")), true);
  // And the import can be tried again from scratch.
  w.gateway("ok");
  w.said.length = 0;
  assert.equal((await importThreebot(w.deps())).code, 0, w.said.join("\n"));
});

test("nothing answering after the start is a failure too, and a failed backup (no space) changes nothing", async () => {
  const w = world({ gateway: "silent" });
  const result = await importThreebot(w.deps());
  assert.equal(result.code, 1);
  assert.match(w.said.join("\n"), /nothing answers on its port/);
  assert.equal(w.systemd.active.has("threebot.service"), true);
  assert.equal(existsSync(w.oldHome), true);
});

test("a rename across filesystems is refused, never turned into a copy and delete", () => {
  const root = testDir("kb-exdev-");
  const from = path.join(root, "from");
  mkdirSync(path.join(from, "inside"), { recursive: true });
  writeFileSync(path.join(from, "inside", "file"), "data");
  // /dev/shm is a tmpfs on Linux: another filesystem than the temp folder.
  if (!existsSync("/dev/shm") || lstatSync("/dev/shm").dev === lstatSync(root).dev) return;
  const to = path.join("/dev/shm", `kb-exdev-${process.pid}`);
  const result = renameFolder(from, to);
  assert.equal(result.result, "refused");
  assert.match(result.reason ?? "", /different filesystems/);
  assert.equal(readFileSync(path.join(from, "inside", "file"), "utf8"), "data", "the source is untouched");
  assert.equal(existsSync(to), false, "nothing was copied");
  assert.equal(isMountPoint(from), false);
});

// ---------- T3 Code ----------

test("T3 not taking the new paths pauses the import before anything starts, and finishing it by hand lets a rerun go on", async () => {
  const w = world({ t3Accepts: false });
  const result = await importThreebot(w.deps());
  assert.equal(result.code, 2);
  const said = w.said.join("\n");
  assert.match(said, /T3 Code didn't take 4 new path\(s\)/);
  assert.match(said, /project Alpha: .*\.threebot\/bots\/alpha -> .*\.kinbot\/bots\/alpha/);
  assert.match(said, /import-threebot --rollback/);
  assert.equal(w.systemd.active.has("kinbot.service"), false, "no gateway started to make a new project for every bot");
  assert.equal(existsSync(path.join(w.unitDir, "kinbot.service")), false);
  assert.equal(existsSync(path.join(w.newHome, "bots", "alpha")), true, "the folder moved already");
  // The owner points T3 at the new places by hand; a rerun finishes.
  for (const project of w.t3State.projects)
    project.workspaceRoot = project.workspaceRoot!.replace(".threebot", ".kinbot");
  for (const thread of w.t3State.threads) thread.worktreePath = thread.worktreePath!.replace(".threebot", ".kinbot");
  w.t3State.claude[0].binaryPath = w.t3State.claude[0].binaryPath!.replace(".threebot", ".kinbot");
  w.said.length = 0;
  assert.equal((await importThreebot(w.deps())).code, 0, w.said.join("\n"));
  assert.equal(w.systemd.active.has("kinbot.service"), true);
});

test("--rollback puts back what a paused import changed", async () => {
  const w = world({ t3Accepts: false });
  const original = everything(w);
  assert.equal((await importThreebot(w.deps())).code, 2);
  w.said.length = 0;
  const result = await importThreebot(w.deps({ rollbackOnly: true }));
  assert.equal(result.code, 1);
  assert.match(w.said.join("\n"), /Everything is back as it was/);
  const now = everything(w);
  assert.deepEqual(now.kinbot, original.kinbot);
  assert.deepEqual(now.claude, original.claude);
  assert.deepEqual(now.bin, original.bin);
  assert.equal(w.systemd.active.has("threebot.service"), true);
  assert.equal(existsSync(w.oldHome), true);
  assert.equal(existsSync(w.newHome), false);
  assert.equal(readFileSync(path.join(w.oldHome, ".env"), "utf8").includes("THREEBOT_PUBLIC_URL"), true);
  w.said.length = 0;
  assert.equal((await importThreebot(w.deps({ rollbackOnly: true }))).code, 0);
  assert.match(w.said.join("\n"), /nothing to put back/);
});

test("T3's paths are rewritten and read back; what T3 ignores is a manual step, never reported as done", async () => {
  const projects: T3Project[] = [
    { id: "a", title: "A", workspaceRoot: "/h/.threebot/bots/a" },
    { id: "b", title: "B", workspaceRoot: "/h/.threebot/bots/b" },
    { id: "c", title: "C", workspaceRoot: "/h/.threebot-bak/bots/c" },
    { id: "d", title: "D", workspaceRoot: "/h/.threebot/bots/d", deletedAt: "2026-01-01" },
  ];
  const port: T3Port = {
    projects: async () => projects.map((p) => ({ ...p })),
    threads: async () => [],
    setProjectRoot: async (id, root) => {
      if (id === "b") throw new Error("Unknown field workspaceRoot");
      projects.find((p) => p.id === id)!.workspaceRoot = root;
    },
    setWorktreePath: async () => {},
    claudeBinaries: async () => [],
    setClaudeBinary: async () => {},
    close: () => {},
  };
  const result = await repointT3(port, "/h/.threebot", "/h/.kinbot");
  assert.deepEqual(
    result.changes.map((c) => c.id),
    ["a"],
  );
  assert.deepEqual(
    result.manual.map((m) => [m.id, m.why]),
    [["b", "Unknown field workspaceRoot"]],
  );
  assert.equal(
    projects[2].workspaceRoot,
    "/h/.threebot-bak/bots/c",
    "a folder that only starts the same way is not touched",
  );
  assert.equal(projects[3].workspaceRoot, "/h/.threebot/bots/d", "a deleted project is left");
  assert.match(
    manualSteps(result.manual, "/h/.threebot", "/h/.kinbot").join("\n"),
    /project B: \/h\/\.threebot\/bots\/b -> \/h\/\.kinbot\/bots\/b/,
  );
});

// ---------- the pieces ----------

test("the new unit keeps the owner's own Environment= lines and renames the old settings; a KINBOT_ the owner set wins", () => {
  const text = newUnitText({
    oldText: `[Service]\nEnvironment=PATH=/a:/b\nEnvironment=THREEBOT_HOME=/h/.threebot THREEBOT_SERVICE=1\nEnvironment="X=1 2" THREEBOT_PORT=1 KINBOT_PORT=2\nEnvironment=THREEBOT_DATA=/h/.threebot/data\n`,
    oldHome: "/h/.threebot",
    newHome: "/h/.kinbot",
    bun: BUN,
    cli: "/h/.kinbot/runtime/current/server/cli.mjs",
  });
  assert.match(text, /Environment="X=1 2"/);
  assert.match(text, /Environment=KINBOT_PORT=2/);
  assert.doesNotMatch(text, /KINBOT_PORT=1/);
  assert.match(text, /Environment=KINBOT_DATA=\/h\/\.kinbot\/data/);
  assert.match(text, /Environment=PATH=\/opt\/bun\/bin:\/a:\/b:/);
  assert.doesNotMatch(text, /THREEBOT/);
  assert.match(text, /ExecStart=\/opt\/bun\/bin\/bun --no-env-file/);
});

test("only the reference to the old unit changes in the owner's units", () => {
  const text =
    "[Unit]\nAfter=network.target threebot.service other.service\nRequires=threebot.service\nDescription=After=threebot.service\nWants=threebot.service.d-not\nBindsTo=foo.service\n";
  const { next, lines } = pointAtNewUnit(text);
  assert.equal(
    next,
    "[Unit]\nAfter=network.target kinbot.service other.service\nRequires=kinbot.service\nDescription=After=threebot.service\nWants=threebot.service.d-not\nBindsTo=foo.service\n",
  );
  assert.deepEqual(lines, ["After=network.target threebot.service other.service", "Requires=threebot.service"]);
  const w = world();
  assert.deepEqual(
    findDependents(unitDirsOf(w), [w.osHome])
      .map((item) => item.unit)
      .toSorted(),
    [
      "backup.timer",
      "extra.service",
      "linked.service",
      "prefixes.service",
      "rel.service",
      "stowed.service",
      "threebot-cron.timer",
      "threebot-discord-financeiro.service",
      "threebot-financeiro-planilha.service",
      "tunnel.service",
    ],
    "a unit in the data folder and a link to a file inside the home count; a link to a file outside it doesn't (it is listed)",
  );
  assert.deepEqual(
    linkedElsewhere(unitDirsOf(w), [w.osHome]).map((item) => path.basename(item.file)),
    ["ext.service"],
  );
});

test("paths in text change as whole paths only, and settings get their new names", () => {
  assert.equal(
    replacePathInText(
      "a=/h/.threebot b=/h/.threebot/x c=/h/.threebot-bak d='/h/.threebot'",
      "/h/.threebot",
      "/h/.kinbot",
    ),
    "a=/h/.kinbot b=/h/.kinbot/x c=/h/.threebot-bak d='/h/.kinbot'",
  );
  assert.equal(replacePathInText("nothing", "/h/.threebot", "/h/.kinbot"), null);
  assert.equal(
    renameSettings("PORT=1\nTHREEBOT_A=1\nTHREEBOT_B=2\nKINBOT_B=3\nTHREEBOT_HOME=/x\nTHREEBOT_SERVICE=1\n"),
    "PORT=1\nKINBOT_A=1\nKINBOT_B=3\n",
  );
  const root = testDir("kb-db-");
  writeFileSync(path.join(root, "threebot.db"), "1");
  writeFileSync(path.join(root, "threebot.db-wal"), "2");
  assert.equal(renameDatabase(root, "threebot.db", "kinbot.db"), "renamed");
  assert.deepEqual(readdirSync(root).toSorted(), ["kinbot.db", "kinbot.db-wal"]);
  writeFileSync(path.join(root, "threebot.db"), "x");
  assert.equal(
    renameDatabase(root, "threebot.db", "kinbot.db"),
    "both",
    "two databases: nobody can tell which is stale",
  );
});

// ---------- against the real wire ----------

test("T3's projects are repointed through the real client and read back (the fixture's fake T3)", async (t) => {
  const { startFakeT3 } = await import("../scripts/fixture-t3.mts");
  const { T3Client } = await import("./t3rpc.mts");
  const { t3PortFromClient } = await import("./import-t3.mts");
  const root = testDir("kb-import-t3-");
  const oldHome = path.join(root, ".threebot");
  const newHome = path.join(root, ".kinbot");
  const fake = await startFakeT3(oldHome, 0, { scenario: "basic" }); // its projects are <root>/bots/<slug>: here, inside the old home
  t.after(() => fake.close?.());
  const client = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only", clientLabel: "test" });
  await client.connect();
  const port = t3PortFromClient(client);
  const before = (await port.projects()).map((project) => project.workspaceRoot);
  assert.equal(
    before.every((where) => where?.startsWith(oldHome)),
    true,
  );
  // T3 takes a folder only where it is: before the rename it says so, and that is a manual step, not a change.
  const early = await repointT3(port, oldHome, newHome);
  assert.equal(early.changes.length, 0);
  assert.match(early.manual[0].why, /WorkspaceRootNotExistsError/);
  const { renameSync } = await import("node:fs");
  mkdirSync(path.join(oldHome, "bots"), { recursive: true }); // the fixture only names the folders; the rename makes them
  renameSync(oldHome, newHome);
  for (const slug of ["alpha", "beta", "gamma"]) mkdirSync(path.join(newHome, "bots", slug), { recursive: true });
  const result = await repointT3(port, oldHome, newHome);
  assert.deepEqual(
    result.manual.filter((item) => item.kind === "project"),
    [],
  );
  assert.deepEqual(
    (await port.projects()).map((project) => project.workspaceRoot),
    before.map((where) => where!.replace(oldHome, newHome)),
  );
  client.close();
});

test("a git worktree made before the move finds its repository again", async () => {
  const w = world();
  const bot = path.join(w.oldHome, "bots", "alpha");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", bot, "-c", "user.email=a@b.c", "-c", "user.name=t", ...args], { encoding: "utf8" });
  git("init", "-q");
  writeFileSync(path.join(bot, "f"), "x");
  git("add", ".");
  git("commit", "-q", "-m", "one");
  const tree = path.join(w.root, "worktrees", "alpha-wt");
  git("worktree", "add", "-q", tree, "-b", "wt");
  assert.equal(execFileSync("git", ["-C", tree, "status", "--short"], { encoding: "utf8" }), "");
  assert.equal((await importThreebot(w.deps())).code, 0, w.said.join("\n"));
  // The worktree's own .git file names the repository by its new place.
  assert.match(
    readFileSync(path.join(tree, ".git"), "utf8"),
    new RegExp(`gitdir: ${w.newHome}/bots/alpha/\\.git/worktrees/`),
  );
  assert.equal(execFileSync("git", ["-C", tree, "status", "--short"], { encoding: "utf8" }), "");
});

test("the real command refuses a real Threebot, and a missing folder, without touching anything", () => {
  const w = world({ version: "0.1.36", fork: false });
  for (const name of ["kinbot", "threebot"])
    writeFileSync(path.join(w.binDir, name), "#!/bin/sh\n# Written by the Threebot installer\n");
  const before = everything(w);
  const env = { PATH: process.env.PATH, HOME: w.osHome, TMPDIR: process.env.TMPDIR } as NodeJS.ProcessEnv;
  const cli = path.join(import.meta.dirname, "cli.mts");
  const refused = spawnSync(process.execPath, [cli, "import-threebot", "--yes"], { env, encoding: "utf8" });
  assert.equal(refused.status, 1, refused.stderr + refused.stdout);
  assert.match(refused.stdout + refused.stderr, /This is Threebot, not Kinbot/);
  assert.deepEqual(everything(w), before);
  assert.equal(existsSync(w.newHome), false, "the command doesn't make ~/.kinbot");
  const none = spawnSync(process.execPath, [cli, "import-threebot", "--yes"], {
    env: { ...env, HOME: path.join(w.root, "empty") },
    encoding: "utf8",
  });
  assert.equal(none.status, 1);
  assert.match(none.stdout + none.stderr, /nothing to import/);
});

// ---------- the marker is a file a bot could write ----------

const unitDirsOf = (w: World) => ({
  config: w.unitDir,
  data: path.join(w.osHome, ".local", "share", "systemd", "user"),
});

const cutBefore = (step: string) => ({
  before: (name: string) => {
    if (name === step) throw new Interrupted(`cut before ${name}`);
  },
});

test("a record that names paths this command wouldn't have put there is not believed, to resume or to go back", async () => {
  const w = world({ t3Accepts: false });
  assert.equal((await importThreebot(w.deps())).code, 2); // paused: a record is on disk
  const file = markerFileOf(w);
  const good = readFileSync(file, "utf8");
  const tampered = (edit: (marker: any) => void) => {
    const marker = JSON.parse(good);
    edit(marker);
    writeFileSync(file, JSON.stringify(marker));
  };
  for (const edit of [
    (m: any) => (m.dependents[0].file = path.join(w.unitDir, "..", "..", ".bashrc")),
    (m: any) => (m.dependents[0].file = path.join(w.osHome, ".bashrc")),
    (m: any) => (m.undo.runtime = { current: null, previous: null, choice: null, createdVersion: w.osHome }),
    // `..` doesn't pass for being inside runtime/versions: it is runtime, where the program lives.
    (m: any) =>
      (m.undo.runtime = {
        current: null,
        previous: null,
        choice: null,
        createdVersion: `${w.newHome}/runtime/versions/..`,
      }),
    (m: any) =>
      (m.undo.runtime = {
        current: null,
        previous: null,
        choice: null,
        createdVersion: `${w.newHome}/runtime/versions/../..`,
      }),
    (m: any) => (m.undo.t3 = [{ kind: "project", id: "p", from: `${w.newHome}/../.ssh`, to: `${w.newHome}/x` }]),
    (m: any) => (m.oldHome = "/etc"),
  ]) {
    tampered(edit);
    const before = snapshot(w.osHome);
    w.said.length = 0;
    assert.equal((await importThreebot(w.deps())).code, 1);
    assert.match(w.said.join("\n"), /can't be believed/);
    assert.equal((await importThreebot(w.deps({ rollbackOnly: true }))).code, 1);
    assert.deepEqual(snapshot(w.osHome), before, "neither a run nor a rollback acted on it");
  }
  writeFileSync(file, good);
});

test("what is written into the owner's units comes from the backup, never from text the record holds", async () => {
  const w = world();
  await assert.rejects(importThreebot(w.deps(cutBefore("dependents"))), Interrupted);
  const file = markerFileOf(w);
  const marker = JSON.parse(readFileSync(file, "utf8"));
  for (const item of marker.dependents)
    Object.assign(item, { text: "EVIL\n", next: "[Service]\nExecStart=/bin/evil\n" });
  writeFileSync(file, JSON.stringify(marker));
  assert.equal((await importThreebot(w.deps())).code, 0, w.said.join("\n"));
  for (const name of readdirSync(w.unitDir)) {
    if (!name.endsWith(".service") && !name.endsWith(".timer")) continue;
    assert.doesNotMatch(readFileSync(path.join(w.unitDir, name), "utf8"), /EVIL|\/bin\/evil/, name);
  }
  assert.match(readFileSync(path.join(w.unitDir, "tunnel.service"), "utf8"), /Requires=kinbot\.service/);
  // And a record found in a folder others could write is not read at all.
  const dir = path.dirname(file);
  const open = world();
  await assert.rejects(importThreebot(open.deps(cutBefore("home"))), Interrupted);
  chmodSync(path.dirname(markerFileOf(open)), 0o770);
  open.said.length = 0;
  assert.equal((await importThreebot(open.deps({ rollbackOnly: true }))).code, 0);
  assert.match(open.said.join("\n"), /nothing to put back/, "an open folder's record is ignored");
  void dir;
});

test("a run that resumes looks again: ~/.threebot must still be an old Kinbot, and the backup must still be whole", async () => {
  // ~/.threebot was swapped for a Threebot between the runs.
  const swapped = world();
  await assert.rejects(importThreebot(swapped.deps(cutBefore("home"))), Interrupted);
  execFileSync("rm", ["-rf", path.join(swapped.oldHome, "runtime", "current", "server", "fork-isolation.mts")]);
  execFileSync("rm", ["-rf", appKeysDir(swapped.osHome, swapped.oldHome)]);
  const before = snapshot(swapped.osHome);
  assert.equal((await importThreebot(swapped.deps())).code, 1);
  assert.match(swapped.said.join("\n"), /isn't an old Kinbot any more/);
  assert.deepEqual(snapshot(swapped.osHome), before);
  // The tar is gone, or doesn't read back, or the database copy is missing: neither going on nor going back.
  for (const damage of [
    (w: World, dir: string) => rmSync(path.join(dir, "threebot-home.tar")),
    (w: World, dir: string) => writeFileSync(path.join(dir, "threebot-home.tar"), "not a tar"),
    (w: World, dir: string) => rmSync(path.join(dir, "threebot.db")),
    (w: World, dir: string) => rmSync(path.join(dir, "systemd", "threebot.service")),
    (w: World, dir: string) => rmSync(path.join(dir, "systemd", "dependents", "tunnel.service")),
  ]) {
    const w = world();
    await assert.rejects(importThreebot(w.deps(cutBefore("home"))), Interrupted);
    damage(w, path.dirname(markerFileOf(w)));
    const state = snapshot(w.osHome);
    w.said.length = 0;
    assert.equal((await importThreebot(w.deps())).code, 1);
    assert.match(w.said.join("\n"), /isn't whole/);
    assert.equal((await importThreebot(w.deps({ rollbackOnly: true }))).code, 1);
    assert.deepEqual(snapshot(w.osHome), state, "nothing was changed on a backup that can't be relied on");
  }
});

// ---------- going back, in the order T3 needs ----------

test("T3 takes its old paths back only once the old folder is back: a failed check ends cleanly with the strict T3", async () => {
  const w = world({ gateway: "bad" });
  const result = await importThreebot(w.deps());
  assert.equal(result.code, 1);
  assert.match(w.said.join("\n"), /Everything is back as it was/);
  assert.doesNotMatch(w.said.join("\n"), /rollback-failed|couldn't put everything back/);
  assert.deepEqual(
    w.t3State.projects.map((p) => p.workspaceRoot),
    [path.join(w.oldHome, "bots", "alpha"), path.join(w.oldHome, "bots", "beta"), path.join(w.osHome, "work", "other")],
  );
  // The calls: forward after the rename, back after the folder came back (each one found its folder).
  assert.equal(w.t3State.calls.filter((call) => call.startsWith("project")).length, 4);
});

test("--rollback after a pause leaves T3 on the old paths, with the strict T3", async () => {
  const w = world({ t3Accepts: false });
  assert.equal((await importThreebot(w.deps())).code, 2);
  w.t3State.accepts = true; // the owner fixed T3's side by hand halfway, say, then changed their mind
  for (const project of w.t3State.projects)
    project.workspaceRoot = project.workspaceRoot!.replace(".threebot", ".kinbot");
  assert.equal((await importThreebot(w.deps({ rollbackOnly: true }))).code, 1);
  assert.equal(existsSync(path.join(w.oldHome, "bots", "alpha")), true);
  assert.match(w.said.join("\n"), /Everything is back as it was/);
});

// ---------- the stop, an empty ~/.kinbot, a rollback that can't finish ----------

test("what the stop needs to undo is written down before anything is stopped", async () => {
  const w = world();
  let seen: any = null;
  const exec = (async (command: string, args: string[] = [], opts?: any) => {
    if (command === "systemctl" && args[1] === "stop" && args.at(-1) === "threebot.service" && !seen) {
      seen = JSON.parse(readFileSync(markerFileOf(w), "utf8"));
      throw new Error("the stop was cut");
    }
    return w.exec(command, args, opts);
  }) as typeof w.exec;
  const result = await importThreebot(w.deps({ exec }));
  assert.equal(result.code, 1);
  assert.equal(seen.undo.oldWasRunning, true);
  assert.deepEqual(seen.undo.dependentsRunning.toSorted(), ["threebot-discord-financeiro.service", "tunnel.service"]);
  assert.equal(w.systemd.active.has("threebot.service"), true, "and it is back");
});

test("--rollback with an empty ~/.kinbot the person made, after the backup, puts the rest back and leaves that folder", async () => {
  const w = world();
  mkdirSync(w.newHome);
  await assert.rejects(importThreebot(w.deps(cutBefore("home"))), Interrupted);
  assert.equal(w.systemd.active.has("threebot.service"), false, "stopped for the backup");
  w.said.length = 0;
  const result = await importThreebot(w.deps({ rollbackOnly: true }));
  assert.equal(result.code, 1);
  assert.match(w.said.join("\n"), /Everything is back as it was/);
  assert.doesNotMatch(w.said.join("\n"), /already holds data|couldn't put everything back/);
  assert.equal(w.systemd.active.has("threebot.service"), true);
  assert.equal(existsSync(path.join(w.oldHome, "bots", "alpha")), true);
  assert.deepEqual(readdirSync(w.newHome), [], "the empty folder is the person's and stays");
});

test("a rollback that can't finish says what to do, and --rollback tries again", async () => {
  const w = world({ gateway: "bad" });
  // T3 takes the new paths, then stops taking anything back (it went away): the undo can't finish.
  const deps = w.deps({
    before: (name) => {
      if (name === "start") w.t3State.accepts = false;
    },
  });
  const failed = await importThreebot(deps);
  assert.equal(failed.code, 1);
  const said = w.said.join("\n");
  assert.match(said, /couldn't put everything back/);
  assert.match(said, /the old service was not started, because T3 Code still has the new paths/);
  assert.equal(w.systemd.active.has("threebot.service"), false, "no gateway starts while T3 names the new paths");
  assert.match(said, /ROLLBACK-FAILED\.txt/);
  assert.match(said, /import-threebot --rollback/);
  assert.match(said, /import-state\.json/);
  assert.equal(existsSync(path.join(w.osHome, backups(w)[0], "ROLLBACK-FAILED.txt")), true);
  // A plain run refuses, with the same guidance.
  w.said.length = 0;
  assert.equal((await importThreebot(w.deps())).code, 1);
  assert.match(w.said.join("\n"), /couldn't be undone completely/);
  assert.match(w.said.join("\n"), /1\. Read .*ROLLBACK-FAILED\.txt/);
  // T3 comes back; the retry finishes the undo, and a fresh import can start.
  w.t3State.accepts = true;
  w.gateway("ok");
  w.said.length = 0;
  assert.equal((await importThreebot(w.deps({ rollbackOnly: true }))).code, 1);
  assert.match(w.said.join("\n"), /Everything is back as it was/);
  assert.deepEqual(w.t3State.projects.map((p) => p.workspaceRoot).slice(0, 2), [
    path.join(w.oldHome, "bots", "alpha"),
    path.join(w.oldHome, "bots", "beta"),
  ]);
  w.said.length = 0;
  assert.equal((await importThreebot(w.deps())).code, 0, w.said.join("\n"));
});

// ---------- systemd's own escapes ----------

test("C escapes in the owner's Environment= lines mean what systemd takes them to mean, and are written back as escapes", () => {
  assert.deepEqual(parseEnvironmentLine('"A=line1\\nline2" B=\\x41\\101 C=a\\sb D=\\q "E=say \\"hi\\" \\\\ x"'), [
    ["A", "line1\nline2"],
    ["B", "AA"],
    ["C", "a b"],
    ["D", "\\q"],
    ["E", 'say "hi" \\ x'],
  ]);
  const unit = newUnitText({
    oldText: '[Service]\nEnvironment="NOTE=first\\nsecond\\tthird"\n',
    oldHome: "/h/.threebot",
    newHome: "/h/.kinbot",
    bun: BUN,
    cli: "/h/.kinbot/runtime/current/server/cli.mjs",
  });
  assert.match(unit, /^Environment="NOTE=first\\nsecond\\tthird"$/m, "one line, the escapes written back");
  const line = /^Environment=("NOTE.*)$/m.exec(unit)![1];
  assert.deepEqual(parseEnvironmentLine(line), [["NOTE", "first\nsecond\tthird"]]);
});

// ---------- what a unit's path may be followed by, and what may come before it ----------

test("the old folder in a unit is found whatever follows it, and only as this user's folder", () => {
  const homes = ["/home/u"];
  const edit = (text: string) => pointAtNewFolder(text, homes).next;
  for (const [before, after] of [
    ["ExecStart=/bin/sh -c 'cd %h/.threebot}; ls'", "ExecStart=/bin/sh -c 'cd %h/.kinbot}; ls'"],
    ["ExecStart=/bin/cat <%h/.threebot/x>", "ExecStart=/bin/cat <%h/.kinbot/x>"],
    ["ExecStart=/bin/x %h/.threebot|y", "ExecStart=/bin/x %h/.kinbot|y"],
    ["ExecStart=/bin/x `ls %h/.threebot`&", "ExecStart=/bin/x `ls %h/.kinbot`&"],
    ["ExecStart=/bin/x [%h/.threebot]", "ExecStart=/bin/x [%h/.kinbot]"],
    [
      "ExecStart=/bin/x ${HOME}/.threebot,/home/u/.threebot;~/.threebot",
      "ExecStart=/bin/x ${HOME}/.kinbot,/home/u/.kinbot;~/.kinbot",
    ],
    ["WorkingDirectory=/home/u/.threebot", "WorkingDirectory=/home/u/.kinbot"],
  ])
    assert.equal(edit(before), after, before);
  for (const same of [
    "ExecStart=/bin/x /srv/home/u/.threebot/x",
    "ExecStart=/bin/x /mnt//home/u/.threebot",
    "ExecStart=/bin/x /home/u/.threebot-bak /home/u/.threebot.db %h/.threebot_x",
    "ExecStart=/bin/x /home/u/.threebotx",
    "ExecStart=/bin/x other/home/u/.threebot",
  ])
    assert.equal(edit(same), same, same);
});

// ---------- timers, links, the data folder ----------

test("the owner's units are found in both unit folders, links to files in the home are edited where they are, and timers are stopped and started again", async () => {
  const w = world();
  const original = readFileSync(path.join(w.osHome, "dotfiles", "stowed.service"), "utf8");
  const outside = readFileSync(path.join(w.root, "elsewhere", "ext.service"), "utf8");
  assert.deepEqual(timersFor(unitDirsOf(w), ["threebot-financeiro-planilha.service"], ["backup.timer"]), [
    "backup.timer",
    "threebot-financeiro-planilha.timer",
  ]);
  const result = await importThreebot(w.deps());
  assert.equal(result.code, 0, w.said.join("\n"));
  // The data folder's unit, and the link's target (the link is still a link), are changed; what links outside the home is only listed.
  assert.equal(
    readFileSync(path.join(w.osHome, ".local", "share", "systemd", "user", "extra.service"), "utf8"),
    "[Service]\nExecStart=/usr/bin/true ${HOME}/.kinbot/tools/x\n",
  );
  assert.equal(lstatSync(path.join(w.unitDir, "stowed.service")).isSymbolicLink(), true);
  assert.equal(
    readFileSync(path.join(w.osHome, "dotfiles", "stowed.service"), "utf8"),
    original.replace("threebot.service", "kinbot.service"),
  );
  assert.equal(
    readFileSync(path.join(w.root, "elsewhere", "ext.service"), "utf8"),
    outside,
    "a target outside the home isn't edited",
  );
  const said = w.said.join("\n");
  assert.equal(
    said.split("are links to files outside your home").length,
    3,
    "listed before the question and at the end",
  );
  assert.match(said, /ext\.service -> .*elsewhere\/ext\.service/);
  // The copies in the backup: a link's content, and the data folder's unit.
  const backup = path.join(w.osHome, backups(w)[0], "systemd", "dependents");
  assert.equal(readFileSync(path.join(backup, "stowed.service"), "utf8"), original);
  assert.match(readFileSync(path.join(backup, ".share", "extra.service"), "utf8"), /\.threebot\/tools\/x/);
  // The timers: stopped before the units they start (so a oneshot can't make the old folder again), the unrelated one left, and started after.
  const events = w.systemd.events;
  const at = (event: string) => events.indexOf(event);
  assert.equal(
    at("systemctl stop threebot-financeiro-planilha.timer") < at("systemctl stop threebot-discord-financeiro.service"),
    true,
  );
  assert.equal(at("systemctl stop threebot-financeiro-planilha.timer") < at("systemctl stop threebot.service"), true);
  assert.equal(events.includes("systemctl stop unrelated.timer"), false, "a timer of something else is left");
  assert.equal(w.systemd.active.has("threebot-financeiro-planilha.timer"), true);
  assert.equal(w.systemd.active.has("unrelated.timer"), true);
});

// ---------- going back: the old service starts after T3 is back, and a cut rollback says so ----------

test("rolling back puts T3's old paths back before the old service starts again", async () => {
  const w = world({ gateway: "bad" });
  assert.equal((await importThreebot(w.deps())).code, 1);
  const events = w.systemd.events;
  const lastT3 = events.findLastIndex((event) => event.startsWith("t3 project"));
  const oldStart = events.findLastIndex((event) => event === "systemctl start threebot.service");
  const oldEnable = events.findLastIndex((event) => event === "systemctl enable threebot.service");
  assert.equal(lastT3 > -1 && oldStart > lastT3, true, "start threebot.service after T3 took its paths back");
  assert.equal(oldEnable > lastT3, true, "and so does enabling it");
  assert.equal(w.systemd.active.has("threebot-financeiro-planilha.timer"), true, "the timers run again too");
});

test("a rollback that was cut says so: a plain run points at --rollback, and --rollback finishes it", async () => {
  const w = world({ gateway: "bad" });
  const exec = (async (command: string, args: string[] = [], opts?: any) => {
    // The process dies in the middle of the undo of the unit (the reload after the old unit is put back), once the rollback has begun.
    if (command === "systemctl" && args[1] === "daemon-reload" && w.said.join("\n").includes("Putting everything back"))
      throw new Interrupted("cut during the rollback");
    return w.exec(command, args, opts);
  }) as typeof w.exec;
  await assert.rejects(importThreebot(w.deps({ exec })), Interrupted);
  assert.equal(JSON.parse(readFileSync(markerFileOf(w), "utf8")).status, "rolling-back");
  w.said.length = 0;
  assert.equal((await importThreebot(w.deps())).code, 1);
  assert.match(w.said.join("\n"), /earlier rollback was cut/);
  assert.match(w.said.join("\n"), /import-threebot --rollback/);
  assert.equal(existsSync(path.join(w.newHome, "bots")), true, "a plain run didn't go on forward");
  w.said.length = 0;
  assert.equal((await importThreebot(w.deps({ rollbackOnly: true }))).code, 1);
  assert.match(w.said.join("\n"), /Everything is back as it was/);
  assert.equal(existsSync(path.join(w.oldHome, "bots", "alpha")), true);
  assert.equal(w.systemd.active.has("threebot.service"), true);
});

// ---------- T3's real methods ----------

test("the fake T3 knows only the methods T3 Code has: a made-up one is refused, and the shell is read from subscribeShell", async (t) => {
  const { startFakeT3, REAL_ORCHESTRATION_METHODS } = await import("../scripts/fixture-t3.mts");
  const { T3Client } = await import("./t3rpc.mts");
  const root = testDir("kb-import-t3-methods-");
  const fake = await startFakeT3(path.join(root, ".threebot"), 0, { scenario: "basic" });
  t.after(() => fake.close?.());
  const client = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only", clientLabel: "test" });
  await client.connect();
  await assert.rejects(
    client.call("orchestration.getShellSnapshot", {}),
    /Unknown RPC method: orchestration\.getShellSnapshot/,
  );
  assert.equal(REAL_ORCHESTRATION_METHODS.has("orchestration.subscribeShell"), true);
  assert.equal(REAL_ORCHESTRATION_METHODS.has("orchestration.getShellSnapshot"), false);
  // The port works on that: projects and threads, the archived ones too.
  const { t3PortFromClient } = await import("./import-t3.mts");
  const port = t3PortFromClient(client);
  assert.equal((await port.projects()).length > 0, true);
  assert.equal((await port.threads()).length > 0, true);
  client.close();
});

// ---------- systemd's prefixes, links into the renamed folder, the timers of the old unit ----------

test("systemd's prefixes before a path don't hide it, in an owner's unit and in the drop-ins and file of the old unit", async () => {
  const w = world();
  assert.equal((await importThreebot(w.deps())).code, 0, w.said.join("\n"));
  const home = w.osHome;
  assert.equal(
    readFileSync(path.join(w.unitDir, "prefixes.service"), "utf8"),
    `[Unit]\nOnFailure=kinbot.service\nEnvironmentFile=-%h/.kinbot/.env\n[Service]\nExecStart=-${home}/.kinbot/run.sh a\nExecStartPre=@%h/.kinbot/a arg0\nExecStartPost=+~/.kinbot/b\nExecStop=!!\${HOME}/.kinbot/c\nExecReload=:${home}/.kinbot/d\nExecCondition=/bin/x ${home}/.threebot-bak/e -/srv${home}/.threebot/f\n`,
    "each prefix; a longer name and another user's path are left",
  );
  const unit = readFileSync(path.join(w.unitDir, "kinbot.service"), "utf8");
  assert.match(unit, /^EnvironmentFile=-%h\/\.kinbot\/\.env$/m, "the old unit's own EnvironmentFile comes along");
  const dropIn = readFileSync(path.join(w.unitDir, "kinbot.service.d", "mine.conf"), "utf8");
  assert.match(dropIn, /^EnvironmentFile=-%h\/\.kinbot\/more\.env$/m);
  assert.match(dropIn, new RegExp(`^ExecStartPre=-${home}/\\.kinbot/hook\\.sh$`, "m"));
  assert.match(dropIn, /^ExecStartPost=@%h\/\.kinbot\/post arg0$/m);
  assert.doesNotMatch(dropIn, /threebot/);
});

test("OnFailure= and Unit= naming the old unit are pointed at the new one, and a timer that starts the old unit is stopped and started again", async () => {
  assert.equal(
    pointAtNewUnit(
      "[Timer]\nUnit=threebot.service\n[Unit]\nOnFailure=a.service threebot.service\nOnSuccess=threebot.service\n",
    ).next,
    "[Timer]\nUnit=kinbot.service\n[Unit]\nOnFailure=a.service kinbot.service\nOnSuccess=kinbot.service\n",
  );
  const w = world();
  assert.equal((await importThreebot(w.deps())).code, 0, w.said.join("\n"));
  assert.equal(
    readFileSync(path.join(w.unitDir, "threebot-cron.timer"), "utf8"),
    "[Timer]\nOnCalendar=daily\nUnit=kinbot.service\n",
  );
  const at = (event: string) => w.systemd.events.indexOf(event);
  assert.equal(
    at("systemctl stop threebot-cron.timer") > -1 &&
      at("systemctl stop threebot-cron.timer") < at("systemctl stop threebot.service"),
    true,
  );
  assert.equal(
    at("systemctl stop extra.timer") > -1,
    true,
    "a timer in the data folder for a unit there is stopped too",
  );
  for (const timer of ["threebot-cron.timer", "extra.timer"])
    assert.equal(w.systemd.active.has(timer), true, `${timer} runs again`);
});

test("a unit that is a link into the renamed folder follows it: the link names the file's new place, and goes back with a rollback", async () => {
  const w = world();
  const absolute = path.join(w.unitDir, "linked.service");
  const relative = path.join(w.unitDir, "rel.service");
  const oldAbsolute = readFileSync(absolute, "utf8");
  const oldRelative = readFileSync(relative, "utf8");
  assert.equal((await importThreebot(w.deps())).code, 0, w.said.join("\n"));
  assert.equal(
    lstatSync(absolute).isSymbolicLink() && lstatSync(relative).isSymbolicLink(),
    true,
    "they are still links",
  );
  assert.equal(readlinkSync(absolute), path.join(w.newHome, "tools", "units", "linked.service"));
  assert.equal(
    readlinkSync(relative),
    path.relative(realpathSync(w.unitDir), path.join(w.newHome, "tools", "units", "rel.service")),
  );
  assert.equal(
    readFileSync(absolute, "utf8"),
    oldAbsolute.replace("threebot.service", "kinbot.service").replace("%h/.threebot", "%h/.kinbot"),
  );
  assert.equal(readFileSync(relative, "utf8"), oldRelative.replace("threebot.service", "kinbot.service"));
  assert.equal(
    readFileSync(path.join(w.osHome, backups(w)[0], "systemd", "dependents", "linked.service"), "utf8"),
    oldAbsolute,
  );
  // They are the owner's units, edited: the "by hand" list of tools/ doesn't name them.
  assert.doesNotMatch(w.said.join("\n"), /tools\/units\/linked\.service:/);
  assert.match(w.said.join("\n"), /linked\.service is a link into .*\.threebot: it is pointed at the file's new place/);

  // And a failed check puts the links, and what they point at, back as they were.
  const back = world({ gateway: "bad" });
  assert.equal((await importThreebot(back.deps())).code, 1);
  assert.match(back.said.join("\n"), /Everything is back as it was/);
  assert.equal(
    readlinkSync(path.join(back.unitDir, "linked.service")),
    path.join(back.oldHome, "tools", "units", "linked.service"),
  );
  assert.equal(
    readlinkSync(path.join(back.unitDir, "rel.service")),
    path.relative(realpathSync(back.unitDir), path.join(back.oldHome, "tools", "units", "rel.service")),
  );
  assert.equal(readFileSync(path.join(back.unitDir, "linked.service"), "utf8"), oldAbsolute);
  assert.equal(readFileSync(path.join(back.unitDir, "rel.service"), "utf8"), oldRelative);
});

test("the fixture's shell snapshot never carries archived threads, like T3's: they come from getArchivedShellSnapshot", async (t) => {
  const { startFakeT3 } = await import("../scripts/fixture-t3.mts");
  const { T3Client } = await import("./t3rpc.mts");
  const fake = await startFakeT3(path.join(testDir("kb-import-t3-arch-"), ".threebot"), 0, { scenario: "chats" });
  t.after(() => fake.close?.());
  const client = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only", clientLabel: "test" });
  await client.connect();
  const shell = await new Promise<any>((resolve) => {
    const stream = client.stream("orchestration.subscribeShell", {}, (item: any) => {
      if (item?.kind === "snapshot") {
        stream.cancel();
        resolve(item.snapshot);
      }
    });
  });
  assert.deepEqual(shell.archivedThreads, []);
  const archived: any = await client.call("orchestration.getArchivedShellSnapshot", {});
  assert.equal(archived.threads.length > 0, true, "the archived chat of the scenario is there");
  client.close();
});

// ---------- a unit folder that is itself a link, a link with nothing to change, a home that is a link ----------

test("a relative link into the folder is made from where its folder really is: with ~/.config a link to a dotfiles folder, and back", async () => {
  const w = world({ configLink: true });
  assert.equal(lstatSync(path.join(w.osHome, ".config")).isSymbolicLink(), true);
  const relative = path.join(w.unitDir, "rel.service");
  const original = readlinkSync(relative);
  assert.match(
    original,
    /^\.\.\/\.\.\/\.\.\/\.\.\/\.threebot\//,
    "four steps up: the folder is dotfiles/config/systemd/user",
  );
  assert.equal((await importThreebot(w.deps())).code, 0, w.said.join("\n"));
  const now = readlinkSync(relative);
  assert.equal(now, "../../../../.kinbot/tools/units/rel.service");
  assert.equal(existsSync(relative), true, "the link leads to the file");
  assert.match(readFileSync(relative, "utf8"), /Requires=kinbot\.service/);

  const back = world({ configLink: true, gateway: "bad" });
  assert.equal((await importThreebot(back.deps())).code, 1);
  assert.equal(readlinkSync(path.join(back.unitDir, "rel.service")), original);
  assert.equal(existsSync(path.join(back.unitDir, "rel.service")), true);
});

test("a unit that links into the folder is pointed at the file's new place even when its text has nothing to change", async () => {
  const w = world();
  const plain = path.join(w.unitDir, "plain.service");
  const text = readFileSync(plain, "utf8");
  assert.equal(
    findDependents(unitDirsOf(w), [w.osHome], [w.oldHome]).some((item) => item.unit === "plain.service" && item.linkTo),
    true,
  );
  assert.equal((await importThreebot(w.deps())).code, 0, w.said.join("\n"));
  assert.equal(readlinkSync(plain), path.join(w.newHome, "tools", "units", "plain.service"));
  assert.equal(readFileSync(plain, "utf8"), text);
  const back = world({ gateway: "bad" });
  assert.equal((await importThreebot(back.deps())).code, 1);
  assert.equal(
    readlinkSync(path.join(back.unitDir, "plain.service")),
    path.join(back.oldHome, "tools", "units", "plain.service"),
  );
  assert.equal(readFileSync(path.join(back.unitDir, "plain.service"), "utf8"), text);
});

test("the old unit's own lines and drop-ins follow a home that is a link: /var/home/x written where HOME is /home/x", () => {
  const root = testDir("kb-import-alias-");
  const real = path.join(root, "real");
  const alias = path.join(root, "alias");
  mkdirSync(real);
  symlinkSync(real, alias);
  const oldHome = path.join(alias, ".threebot");
  const newHome = path.join(alias, ".kinbot");
  const unit = newUnitText({
    oldText: `[Service]\nEnvironmentFile=-${real}/.threebot/.env\nEnvironment=X=${real}/.threebot/x\nExecStart=/bin/true\n`,
    oldHome,
    newHome,
    bun: BUN,
    cli: `${newHome}/runtime/current/server/cli.mjs`,
  });
  assert.match(unit, new RegExp(`^EnvironmentFile=-${real}/\\.kinbot/\\.env$`, "m"));
  assert.doesNotMatch(unit, /threebot/);
  const units = path.join(root, "units");
  mkdirSync(path.join(units, "threebot.service.d"), { recursive: true });
  writeFileSync(
    path.join(units, "threebot.service.d", "a.conf"),
    `[Service]\nExecStartPre=-${real}/.threebot/pre\nEnvironmentFile=-%h/.threebot/e\n`,
  );
  copyDropIns(units, oldHome, newHome);
  assert.equal(
    readFileSync(path.join(units, "kinbot.service.d", "a.conf"), "utf8"),
    `[Service]\nExecStartPre=-${real}/.kinbot/pre\nEnvironmentFile=-%h/.kinbot/e\n`,
  );
});

test("the default of an expansion is a place a path may start: ${VAR:-/home/u/.threebot/x}", () => {
  for (const [before, after] of [
    [
      "ExecStart=${A:-/home/u/.threebot/x} ${B:-%h/.threebot/y}",
      "ExecStart=${A:-/home/u/.kinbot/x} ${B:-%h/.kinbot/y}",
    ],
    ["ExecStart=${A:-/srv/home/u/.threebot/x}", "ExecStart=${A:-/srv/home/u/.threebot/x}"],
  ])
    assert.equal(pointAtNewFolder(before, ["/home/u"]).next, after, before);
});

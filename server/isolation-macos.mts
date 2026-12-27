// (#78, U11) Bot isolation on macOS: the same plan as bubblewrap on Linux (`isolationPlan`), as a `sandbox-exec` profile.
// The wrapper finds which session starts (the owner's, a bot's, or one in a project a bot was made from) as the Linux one does,
// then runs Claude Code inside the profile, with that session's folders as parameters. macOS has no mounts: a hidden path is
// denied (EPERM), not empty, and nothing can be put in another's place. So a bot's session writes only its own folders, its
// own temp folder and the few files of Claude's that hold nothing that runs. Nested `sandbox-exec` fails (`sandbox_apply:
// Operation not permitted`, exit 71), so Claude Code's own sandbox is off in these sessions and this profile is the only one.
// What macOS can't do that Linux does is in docs/design/ISOLATION.md ("macOS").
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import {
  BOT_LOCKED_FILES,
  BOT_SECRET_FILES,
  BOT_TOOLS_DIR,
  CLAUDE_LOOKUP,
  CONTAINER_BOTS_NAME,
  SETUP_MARK,
  WRAPPER_NAME,
  bwrapStatus,
  canonicalPath,
  findBwrap,
  canonicalPlan,
  renderWrapper,
  safetyChecks,
  sessionKindSteps,
  type BwrapStatus,
  type IsolationPlan,
  type T3Relay,
  ownMemoryCommand,
  relayStep,
} from "./isolation.mts";
import { claudeFolderStep } from "./own-files.mts";
import { ownSettings, peopleSettings } from "./people-lock.mts";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
/** The profile a wrapper runs its sessions in, beside it in `bin/` (read-only in every session). */
export const profileName = (wrapper: string) => `${wrapper}.sb`;
/** Where a path that a session doesn't have goes, so a rule never matches it. */
const NONE = "/nonexistent/kinbot";
/** A timeout macOS has without coreutils: perl's alarm outlives the `exec`. */
const MAC_TIMEOUT = "/usr/bin/perl -e 'alarm shift; exec @ARGV or exit 127'";

/** Whether `sandbox-exec` runs here: the same question `bwrapStatus` asks on Linux. */
export function sandboxExecStatus(file = SANDBOX_EXEC): BwrapStatus {
  if (!existsSync(file)) return { ok: false, reason: `${file} is missing, so bots can't be isolated on this Mac.` };
  const run = spawnSync(file, ["-p", "(version 1)(allow default)", "/usr/bin/true"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (run.status === 0) return { ok: true, bwrap: file };
  const said = String(run.stderr || run.error?.message || `exit ${run.status}`).trim();
  // Kinbot itself running inside a sandbox (a launcher of the organization's) can't start another.
  return { ok: false, reason: `${file} cannot start a sandbox here (${said}).` };
}

/** The sandbox the wrapper needs on this platform: bubblewrap on Linux, `sandbox-exec` on macOS. */
export const wrapperStatus = (platform: NodeJS.Platform = process.platform): BwrapStatus =>
  platform === "darwin" ? sandboxExecStatus() : bwrapStatus(platform);

/** The wrapper for this platform (`renderWrapper` or `renderMacWrapper`), and the profile beside it on macOS. */
export function renderPlatformWrapper(
  platform: NodeJS.Platform,
  args: {
    bwrap: string;
    claude: string;
    plan: IsolationPlan;
    relay?: T3Relay;
    gitFirst?: string;
    name: string;
    binDir: string;
  },
): { script: string; profile?: string; people?: string; own?: string } {
  if (platform !== "darwin") {
    const { relay, binDir } = args;
    const botsRoot = canonicalPath(args.plan.botsRoot);
    return {
      script: renderWrapper(args),
      people: peopleSettings(botsRoot),
      // Without the relay no conversation has a key to ask with.
      ...(relay ? { own: ownSettings(botsRoot, (file) => ownMemoryCommand(relay.runtime, binDir, file)) } : {}),
    };
  }
  const profile = macProfile(args.plan);
  return {
    script: renderMacWrapper(
      { ...args, sandbox: args.bwrap, profile: path.join(args.binDir, profileName(args.name)) },
      profile,
    ),
    profile,
  };
}

// --- The profile ---------------------------------------------------------------------------------------------------------------

/** A path as an SBPL string. */
const str = (value: string) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
/** A path as part of an SBPL regex: every character that means something there is escaped. */
const rx = (value: string) => value.replaceAll(/[\\^$.|?*+()[\]{}"]/g, (c) => `\\${c}`);
const ok = (file: string) => path.isAbsolute(file) && !/[\0\r\n]/.test(file);
const unique = (list: string[]) => [...new Set(list.filter(ok))];
/**
 * What else APFS finds for a letter or two of an ASCII name, besides the other case: measured on macOS 26 by looking up every code
 * point in place of a letter, and of each pair of letters. `ſ` is found for `s`, the Kelvin sign for `k`, and the ligatures for two.
 */
const APFS_FOLDS: [string, string][] = [
  ["s", "ſ"],
  ["k", "K"],
  ["ss", "ß"],
  ["ss", "ẞ"],
  ["ff", "ﬀ"],
  ["fi", "ﬁ"],
  ["fl", "ﬂ"],
  ["ffi", "ﬃ"],
  ["ffl", "ﬄ"],
  ["st", "ﬅ"],
  ["st", "ﬆ"],
];
/**
 * A name as a regex that matches every spelling APFS takes for it (`config`, `CONFIG`, `conﬁg`; `hooks`, `hooKſ`). The sandbox, measured,
 * already compares names this way on a Mac's disk; the rules say so themselves, so they don't depend on it.
 */
export function anyCase(name: string): string {
  const at = (i: number): string => {
    if (i >= name.length) return "";
    const c = name[i]!;
    const one = c.toLowerCase() !== c.toUpperCase() ? `[${c.toUpperCase()}${c.toLowerCase()}]` : rx(c);
    const rest = name.slice(i).toLowerCase();
    const singles = APFS_FOLDS.filter(([from]) => from.length === 1 && rest.startsWith(from)).map(([, to]) => to);
    const letter = singles.length ? `(${[one, ...singles].join("|")})` : one;
    const ligatures = APFS_FOLDS.filter(([from]) => from.length > 1 && rest.startsWith(from)).map(
      ([from, to]) => `${to}${at(i + from.length)}`,
    );
    return ligatures.length ? `(${letter}${at(i + 1)}|${ligatures.join("|")})` : `${letter}${at(i + 1)}`;
  };
  return at(0);
}
/** The names of a git folder the wrapper's rules deny, as `anyCase` writes them. */
const FOLDED = {
  logs: "logs",
  worktrees: "worktrees",
  refs: "refs",
  remotes: "remotes",
  config: "config",
  configWorktree: "config.worktree",
  commondir: "commondir",
  gitdir: "gitdir",
  hooks: "hooks",
  modules: "modules",
  objects: "objects",
};
const literal = (file: string) => `(literal ${str(file)})`;
const subpath = (dir: string) => `(subpath ${str(dir)})`;
/** An `(if ... (begin` block, its lines indented and closed. */
const block = (head: string, lines: string[]) => [head, ...lines.filter(Boolean).map((line) => `  ${line}`), `))`];
const rule = (head: string, filters: string[]) => (filters.length ? `(${head}\n  ${filters.join("\n  ")})` : "");

/**
 * The real path of each name directly in `dir` that is a link, when it leads somewhere but the home folder or `/`: a link in a
 * read-only folder still writes through to its target (`~/.config/fish` into a dotfiles repository), so the target is read-only too.
 * Read when the profile is written: the gateway writes it again when it starts.
 */
function linkTargets(dir: string, home: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const name of names) {
    const at = path.join(dir, name);
    try {
      if (!lstatSync(at).isSymbolicLink()) continue;
      const target = realpathSync(at);
      if (target !== "/" && !`${home}/`.startsWith(`${target}/`)) found.push(target);
    } catch {}
  }
  return found;
}

/**
 * Daemons a bot's session may ask for (`mach-lookup`): the ones Claude Code's own macOS sandbox allows its commands, less those that
 * open apps or send Apple Events (Launch Services, `appleeventsd`, the quarantine resolver), plus DNS and network settings. Any other
 * daemon is refused: one that acts for its caller would act outside the sandbox (measured: `launchctl submit`, `open`, `osascript`
 * telling Finder to make a folder, `shortcuts`, `defaults write` through `cfprefsd`, `pbpaste`).
 */
export const MAC_DAEMONS = [
  "com.apple.FontObjectsServer",
  "com.apple.fonts",
  "com.apple.logd",
  "com.apple.system.logger",
  "com.apple.system.notification_center",
  "com.apple.system.opendirectoryd.libinfo",
  "com.apple.system.opendirectoryd.membership",
  "com.apple.bsd.dirhelper",
  "com.apple.trustd",
  "com.apple.trustd.agent",
  // The keychain: Claude Code keeps its sign-in there on most Macs. A bot reaches the items whose access list lets any program read them.
  "com.apple.SecurityServer",
  "com.apple.securityd.xpc",
  "com.apple.lsd.mapdb",
  "com.apple.PowerManagement.control",
  "com.apple.SystemConfiguration.DNSConfiguration",
  "com.apple.SystemConfiguration.configd",
  "com.apple.distributed_notifications@Uv3",
  // File watching (`fs.watch`, a dev server's reload): it only tells what changed.
  "com.apple.FSEvents",
];

/**
 * Claude's folders a bot's session writes (`~/.claude/<name>`): its own transcripts' folder comes as a parameter. Every other one is
 * read-only, since another session reads or runs it: `shell-snapshots` and `session-env` are sourced by every Bash command of their
 * session, `file-history` is written back by a rewind, `plugins`, `skills`, `hooks`, `agents` and `commands` run, `teams`, `tasks`,
 * `jobs`, `scheduled-tasks` and `agent-memory` are read by other sessions as instructions, `sessions`, `daemon` and `ide` reach other
 * running sessions, and `.claude.json` (and its `backups`) names MCP servers your own `claude` starts with no sandbox.
 */
export const CLAUDE_WRITABLE = ["todos", "statsig", "plans", "paste-cache"];
/** Claude's files a bot's session appends to but doesn't read: what was typed in every session. */
export const CLAUDE_APPEND_ONLY = ["history.jsonl"];
/** Claude's state of every session that a bot's session doesn't read (#178), besides the other sessions' transcripts. */
export const CLAUDE_PRIVATE = [
  "history.jsonl",
  "stats-cache.json",
  "file-history",
  "session-env",
  "shell-snapshots",
  "sessions",
  "daemon",
  "ide",
  "debug",
  "backups",
  "teams",
  "tasks",
  "jobs",
  "scheduled-tasks",
  "agent-memory",
  "bridge-spawn",
];

/** Browsers' and apps' data on macOS, whole, which a bot's session doesn't read: their cookies hold Kinbot's session among others. */
const MAC_PROFILE_DIRS = [
  "Library/Safari",
  "Library/Cookies",
  "Library/Containers/com.apple.Safari",
  "Library/Application Support/Google",
  "Library/Application Support/Chromium",
  "Library/Application Support/BraveSoftware",
  "Library/Application Support/Microsoft Edge",
  "Library/Application Support/Vivaldi",
  "Library/Application Support/Arc",
  "Library/Application Support/Firefox",
  "Library/Application Support/zen",
  "Library/Application Support/net.imput.helium",
  "Library/Application Support/com.operasoftware.Opera",
];
/** (#67) What a bot's session can't read on a Mac besides the plan's, by the Access tab's group: the profile, the Mac's browsers, `~/.ssh`. */
export const macHiddenExtras = (home: string): { browsers: string[]; credentials: string[] } => ({
  browsers: MAC_PROFILE_DIRS.map((dir) => path.join(home, dir)),
  credentials: [path.join(home, ".ssh")],
});
/** Every app's data folder whose cookies and site storage read as denied in every session, as `APP_PROFILE_STORES` on Linux. */
const MAC_APP_STORES = ["Cookies", "Cookies-journal", "Network", "Local Storage", "Session Storage", "IndexedDB"];

/**
 * (#78) What macOS starts or loads by itself from the home folder, read-only in every session as `~/.config` is on Linux: launchd's
 * agents (loaded at the next login), login and background items, preferences (Terminal's and iTerm's run a command when they open),
 * folder actions, services and the plug-in folders apps load from. launchd refuses `submit` and `bootstrap` from a sandboxed process.
 */
export const MAC_AUTOSTART = [
  "Library/LaunchAgents",
  "Library/LaunchDaemons",
  "Library/StartupItems",
  "Library/Preferences",
  "Library/Application Support/com.apple.backgroundtaskmanagementagent",
  "Library/Application Support/iTerm2",
  "Library/Workflows",
  "Library/Scripts",
  "Library/Services",
  "Library/Frameworks",
  "Library/ScriptingAdditions",
  "Library/Input Methods",
  "Library/Spotlight",
  "Library/QuickLook",
  "Library/PreferencePanes",
  "Library/Screen Savers",
  "Library/Internet Plug-Ins",
  "Library/Audio/Plug-Ins",
  "Library/Mail/Bundles",
  ".hammerspoon",
];

/**
 * (#78 second review) The apps whose own config names a program they run, in `~/Library/Application Support`: read-only in every
 * session, as all of `~/.config` is on Linux. Claude Desktop starts the MCP servers of `claude_desktop_config.json` outside any
 * sandbox; the editors run tasks, terminal profiles and extensions from theirs; the terminals a `command`; the launchers their workflows.
 * Not the whole folder: the tools a session runs keep their state there (`vitest`, `turborepo`, `devcert`, the owner's ai-memory).
 * Paths from the home folder.
 */
export const MAC_APP_CONFIG = [
  "Claude",
  "Code",
  "Code - Insiders",
  "VSCodium",
  "Cursor",
  "Windsurf",
  "Kiro",
  "Zed",
  "JetBrains",
  "Sublime Text",
  "Sublime Text 3",
  "Sublime Merge",
  "Codex",
  "com.openai.codex",
  "com.mitchellh.ghostty",
  "dev.warp.Warp-Stable",
  "Alfred",
  "Keyboard Maestro",
  "BetterTouchTool",
  "com.raycast.macos",
  // (#78 third review) The editors built on VS Code that came after.
  "Antigravity",
  "Trae",
  "Positron",
]
  .map((app) => `Library/Application Support/${app}`)
  // Their extensions, which they load and run at the next start, live in the home folder.
  .concat(
    [
      ".vscode",
      ".vscode-insiders",
      ".vscode-oss",
      ".cursor",
      ".windsurf",
      ".kiro",
      ".antigravity",
      ".trae",
      ".positron",
    ].map((dir) => `${dir}/extensions`),
  );

/** Where the user's PATH tools keep what they install (`~/.bun`, `~/.cargo`...): read-only for a bot's session, like Linux's `botPathDirs`. */
const darwinDockerSocket = "/private/var/run/docker.sock";

/**
 * The profile, one for all sessions of a wrapper. Every path is resolved now (macOS rules match real paths); what depends on the
 * session comes as a parameter from the wrapper (`KIND`: `owner`, `project` or `bot`; `BOT`, `WORK`, `TRANSCRIPT`, `CACHE`, `TMP`;
 * `CONTAINERS` = 1 for a bot the owner let use Docker). In SBPL the last rule that matches wins, so each part narrows the one above.
 */
export function macProfile(plan: IsolationPlan, home: string = plan.home): string {
  const c = canonicalPlan(plan);
  const h = canonicalPath(home);
  const inHome = (name: string) => path.join(h, name);
  const claude = canonicalPath(plan.botClaude.dir);
  const hideFiles = unique([...c.hideFiles]);
  const hideDirs = unique([...c.hideDirs]);
  const locked = [...c.readOnlyDirs, ...MAC_AUTOSTART.map(inHome), ...MAC_APP_CONFIG.map(inHome)];
  const readOnlyDirs = unique([...locked, ...locked.flatMap((dir) => linkTargets(dir, h))]);
  const readOnlyFiles = unique(c.readOnlyFiles);
  const pins = unique(
    [...hideFiles, ...hideDirs, ...c.required, ...readOnlyDirs, ...readOnlyFiles].flatMap((file) => {
      const up: string[] = [];
      for (let dir = path.dirname(file); dir !== path.dirname(dir) && dir !== h; dir = path.dirname(dir)) up.push(dir);
      return up.filter((dir) => dir.startsWith(`${h}/`));
    }),
  );
  // (#166, #168) In a bot's session and in one of a bot made from a project: Kinbot's database and logs, the owner's credentials and
  // the browsers' data. `~/.ssh` too, but for what ssh needs to know a host (the keys stay with the agent).
  const credentials = unique([
    ...c.botCredentialDirs.map(canonicalPath),
    ...c.botCredentialFiles.map(canonicalPath),
    ...c.botAgentDirs.map(canonicalPath),
    inHome(".ssh"),
  ]);
  const sharedHidden = unique([...c.botDataFiles, ...c.botDataDirs, ...credentials, ...MAC_PROFILE_DIRS.map(inHome)]);
  // (#101, #111, #178) Only in a bot's session: the owner's ai-memory, T3's and Codex's data, Kinbot's per-session folders, Claude's
  // other accounts and every session's history.
  const botHidden = unique([
    ...c.botHideDirs,
    ...c.botHideFiles,
    ...c.botPrivateDirs,
    ...c.botEmptyDirs,
    c.botSessions,
    ...plan.botClaude.others.map(canonicalPath),
    ...CLAUDE_PRIVATE.map((name) => path.join(claude, name)),
  ]);
  const containerDirs = unique([
    ...plan.containers.dirs.map(canonicalPath),
    ...plan.containers.sockets.map(canonicalPath),
  ]);
  const appStores = unique(
    [inHome("Library/Application Support"), ...c.appDataDirs].flatMap((dir) => {
      try {
        return readdirSync(dir).flatMap((app) => MAC_APP_STORES.map((store) => path.join(dir, app, store)));
      } catch {
        return [];
      }
    }),
  ).filter((file) => existsSync(file));
  const devices = [
    literal("/dev/null"),
    literal("/dev/zero"),
    literal("/dev/random"),
    literal("/dev/urandom"),
    literal("/dev/dtracehelper"),
    literal("/dev/tty"),
    literal("/dev/ptmx"),
    `(regex #"^/dev/ttys[0-9]+$")`,
    `(regex #"^/dev/fd/")`,
  ];
  const param = (name: string) => `(param ${str(name)})`;
  const sub = (name: string) => `(subpath ${param(name)})`;
  const under = (name: string, rest: string) => `(subpath (string-append ${param(name)} ${str(rest)}))`;
  const at = (name: string, rest: string) => `(literal (string-append ${param(name)} ${str(rest)}))`;
  // The session's folder itself and `.git`, so neither can be renamed away and replaced: by a file that points T3's git at a folder of the
  // bot's, or by a link (to the home folder) that the next session would take as its folder. `.claude`, `.codex` and `.pi` the same, or
  // renaming one would take the hardening (and its deny list for T3's tools) with it, and the bot could write its own.
  const lockedOwn = (name: string) => [
    `(literal ${param(name)})`,
    ...BOT_LOCKED_FILES.map((file) => at(name, `/${file}`)),
    ...OWN_LOCKED.map((file) => at(name, `/${file}`)),
    under(name, "/.vscode"),
    under(name, "/.idea"),
  ];
  const otherBots = `(regex #"^${rx(c.botsRoot)}/[^/]+/(${[...BOT_LOCKED_FILES, ...BOT_SECRET_FILES].map(rx).join("|")})$")`;
  const unixSockets = (dirs: string[]) => dirs.map((dir) => `(remote unix-socket (subpath ${str(dir)}))`);

  // Each part is written once and put in twice: in SBPL the last rule that matches wins, and a session's own folders are allowed after
  // these, so they come again at the end. A project a bot was made from may hold `~/.config`, `~/.kinbot/bin` or the whole home folder.
  const everyDenies = [
    rule("deny file-read* file-write*", [...hideFiles.map(literal), ...hideDirs.map(subpath)]),
    rule(
      "deny file-read* file-write*",
      c.hideChildFiles.map((dir) => `(require-all (regex #"^${rx(dir)}/[^/]+$") (vnode-type REGULAR-FILE))`),
    ),
    rule(
      "deny file-read*",
      appStores.map((file) => (/\/(Cookies|Cookies-journal)$/.test(file) ? literal(file) : subpath(file))),
    ),
    rule("deny file-write*", [...readOnlyDirs.map(subpath), ...readOnlyFiles.map(literal), ...pins.map(literal)]),
  ];
  const sharedDenies = [
    rule("deny file-read* file-write*", sharedHidden.map(subpath)),
    rule("deny network-outbound", unixSockets(sharedHidden)),
    `(allow file-read-metadata ${literal(inHome(".ssh"))})`,
    rule("allow file-read*", [literal(inHome(".ssh/known_hosts")), literal(inHome(".ssh/config"))]),
    rule("allow file-write*", [literal(inHome(".ssh/known_hosts"))]),
    `;; The other bots' tool config holds their bearers.`,
    `(deny file-read* ${otherBots})`,
  ];
  // What runs outside the sandbox from the session's folders: T3's git there, and the gateway's servers in .mcp.json.
  // (#78 second review) And no `.git` of its own anywhere: a repository the bot makes in its folder (`git init sub`, a clone, a `.git`
  // file or link) has a config git outside reads and obeys: T3's git, the owner's, recursing into it as a submodule once its index names
  // it (`git status` runs its `core.fsmonitor`, a `filter.<x>.clean`; T3 asks with `--ignore-submodules=none`, and a `.gitmodules` the
  // bot writes overrides any setting of the repository's). Only the session's own git folders are left out.
  // (#78 third review) Nor a bare repository: with `.git/HEAD` gone, git takes the folder itself for one when it holds `HEAD`, `objects`
  // and `refs`, and obeys the `config` beside them. So no file named `HEAD` (in any case: APFS finds `head` for `HEAD`) is made but the
  // session's own (`HEADRX`: its git folders' `HEAD`, reflog, worktrees' and remotes' `HEAD`); the folders that hold those can't be
  // moved out (`KEEPRX`) or get a `commondir` (`GITRX`), and nothing in a `.git` is cloned (`clonefile` copies a whole tree, `HEAD` and
  // all, under a new name). A bare clone (`x.git`) and a multi-commit cherry-pick or revert don't work.
  // (#78 fourth review) Behind a link (`ln -s .git/logs x`), one of those folders made a repository where it stood was found by the
  // owner's git there, which ran its fsmonitor and filters. So each lacks for good one thing git needs (`NESTRX`): the reflog's and a
  // worktree's get no `objects` or `config` (of any kind: git only asks that `objects` be executable, so a file with `chmod +x` passes),
  // a remote's no `refs`; and none of them, nor the folders on the way, is made or removed in the session (`KEEPRX`: a folder moved in
  // whole brings its names along, and a rename and a `mkdir` are the same to the sandbox), so the wrapper makes the ones git uses first.
  // (#78 fifth review) Those names in every spelling APFS finds (`COMMONDIR`, `conﬁg`, `hookſ`: `anyCase`), and another worktree's
  // folder of the same `.git` (`WORKTREERX`, but its reflog): its `HEAD` written here switched another session's branch.
  const ownGit = (name: string) => `(require-not (subpath (string-append ${param(name)} "/.git")))`;
  const ownDenies = [
    `(deny file-write* (require-all (regex #"/[.][Gg][Ii][Tt](/|$)") ${ownGit("BOT")} ${ownGit("WORK")} (require-not ${sub("GITDIR")})))`,
    `(deny file-write* (require-all (regex #"/[Hh][Ee][Aa][Dd]$") (require-not (regex (param "HEADRX")))))`,
    `(deny file-write* (regex (param "NESTRX")))`,
    `(deny file-write-create file-write-unlink (regex (param "KEEPRX")))`,
    `(deny file-clone (regex #"/[.][Gg][Ii][Tt](/|$)"))`,
    `(deny file-write* (require-all (regex (param "WORKTREERX")) (require-not (regex (param "OWNWORKTREERX")))))`,
    rule("deny file-write*", [
      ...lockedOwn("BOT"),
      ...lockedOwn("WORK"),
      `(literal ${param("GITDIR")})`,
      `(regex (param "GITRX"))`,
    ]),
  ];
  // Podman and Docker: their sockets start containers outside the sandbox, unless the owner let this bot use them.
  const containerDenies = [
    `(if (not (string=? (param "CONTAINERS") "1")) (begin`,
    rule("deny file-read* file-write*", [...containerDirs.map(subpath), literal(darwinDockerSocket)]),
    rule("deny network-outbound", [
      ...unixSockets(containerDirs),
      `(remote unix-socket (path-literal ${str(darwinDockerSocket)}))`,
    ]),
    `))`,
  ];
  const botDenies = [
    rule("deny file-read* file-write*", botHidden.map(subpath)),
    rule("deny network-outbound", unixSockets(botHidden)),
    `;; What was typed in every session: Claude adds to it, and doesn't read it back here.`,
    rule(
      "allow file-write-data",
      CLAUDE_APPEND_ONLY.map((name) => literal(path.join(claude, name))),
    ),
  ];

  return [
    `(version 1)`,
    `;; Written by Kinbot (server/isolation-macos.mts) for "Isolate bots from Kinbot's secrets". docs/design/ISOLATION.md, "macOS".`,
    `(allow default)`,
    `(define (kind? name) (string=? (param "KIND") name))`,
    `(define (shared?) (or (kind? "bot") (kind? "project")))`,
    ``,
    `;; Every session: Kinbot's keys and tokens are not there, what would undo the sandbox or start at the next login is read-only,`,
    `;; and nothing opens an app, sends an Apple Event or writes preferences (launchd itself refuses jobs from a sandboxed process).`,
    ...everyDenies,
    `(deny lsopen)`,
    `(deny appleevent-send)`,
    `(deny user-preference-write)`,
    rule("allow file-write*", c.writableDirs.map(subpath)),
    ``,
    `;; A bot's session, and one in a project a bot was made from: no daemon that acts for it, no process but its own.`,
    ...block(`(if (shared?) (begin`, [
      `(deny mach-lookup)`,
      rule(
        "allow mach-lookup",
        MAC_DAEMONS.map((name) => `(global-name ${str(name)})`),
      ),
      `(deny signal (target others))`,
      // Its process group is T3's too (T3 and every other session): measured, `others` alone lets a session kill them.
      `(deny signal (target pgrp))`,
      `(allow signal (target same-sandbox))`,
      ...sharedDenies,
      `;; Writes: only the session's own folders, its temp folder and the Claude files that run nothing.`,
      `(deny file-write* (subpath "/"))`,
      rule("allow file-write*", [
        sub("BOT"),
        sub("WORK"),
        sub("GITDIR"),
        sub("TMP"),
        sub("TRANSCRIPT"),
        sub("CACHE"),
        ...devices,
        ...CLAUDE_WRITABLE.map((name) => subpath(path.join(claude, name))),
        literal(inHome(".ssh/known_hosts")),
        subpath(inHome(".local/state/claude/locks")),
      ]),
      ...ownDenies,
      ...containerDenies,
    ]),
    ``,
    `;; A bot's session: the bots' folder holds only its own and Kinbot's shared memory (read-only), and none of the other sessions'.`,
    ...block(`(if (kind? "bot") (begin`, [
      rule("deny file-read* file-write*", [subpath(c.botsRoot), subpath(path.join(claude, "projects"))]),
      ...botDenies,
      rule("allow file-read-metadata", [
        literal(c.botsRoot),
        literal(c.appDir),
        literal(path.join(claude, "projects")),
      ]),
      rule("allow file-read* file-write*", [sub("BOT"), sub("TRANSCRIPT")]),
      rule("allow file-read*", c.botAppFiles.map(literal)),
      ...ownDenies,
    ]),
    ``,
    `;; A project's session: of Kinbot's shared folder only the memory the bots share, read-only (#306).`,
    ...block(`(if (kind? "project") (begin`, [
      rule("deny file-read* file-write*", [subpath(c.appDir)]),
      rule("allow file-read-metadata", [literal(c.appDir)]),
      rule("allow file-read*", c.botAppFiles.map(literal)),
    ]),
    ``,
    `;; Last: what no session's own folder opens again.`,
    ...everyDenies,
    `(if (not (shared?)) ${rule("allow file-write*", c.writableDirs.map(subpath)) || "(begin)"})`,
    ...block(`(if (shared?) (begin`, [...sharedDenies, ...ownDenies, ...containerDenies]),
    ...block(`(if (kind? "bot") (begin`, [...botDenies, ...ownDenies]),
    ``,
  ]
    .filter((line, i, all) => line !== "" || all[i - 1] !== "")
    .join("\n");
}

/** Under a session's own folder (`BOT`, `WORK`), the names it can't write, rename or make. */
export const OWN_LOCKED = [
  ".git",
  ".claude",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".codex",
  ".pi",
  ...BOT_SECRET_FILES,
];

// --- The wrapper ---------------------------------------------------------------------------------------------------------------

/**
 * The macOS wrapper. It checks what the Linux one checks (`safetyChecks`, the Claude it runs), finds the session's kind with the same
 * shell (`sessionKindSteps`), gives a bot's session its own temp folder and its own install folders, starts the T3 tools relay as the
 * Linux one does, and `exec`s `sandbox-exec` with the profile beside it, so T3 still holds the process it launched.
 */
export function renderMacWrapper(
  {
    sandbox,
    claude,
    plan,
    relay,
    profile,
  }: {
    sandbox: string;
    claude: string;
    plan: IsolationPlan;
    relay?: T3Relay;
    /** Where the profile is (`profileName`). */
    profile: string;
  },
  profileText: string = macProfile(plan),
): string {
  const c = canonicalPlan(plan);
  const { inBot, projectSession } = sessionKindSteps(c, { strict: true });
  const { swappable, links, checks } = safetyChecks(c);
  const claudeDir = canonicalPath(plan.botClaude.dir);
  const caches = path.join(canonicalPath(plan.home), "Library/Caches/claude-cli-nodejs");
  const attachments = c.botKeepDirs.find(({ view }) => view === "attachments")?.dir;
  // (#159) A bot's own installs and caches go to its folder: everything else in the home folder is read-only for it. The bot can swap
  // any of these for a link at any time, so none is resolved into the profile (`T` is the path as written, and the profile compares real
  // paths: through a link it matches nothing) and they are made inside a sandbox that writes only the session's folder, so a link swapped
  // in between the test and the `mkdir` makes nothing elsewhere.
  const own = `td=; if [ -n "$k" ]; then td=\${o:-$v}; elif [ -n "$q" ]; then td=\${xj:-$xt}; fi; T=${NONE}; if [ -n "$td" ]; then tb=$td/${path.dirname(BOT_TOOLS_DIR)}; tt=$td/${BOT_TOOLS_DIR}; for f in "$tb" "$tt" "$tt/bin" "$tb/tmp" "$tb/cache"; do [ -L "$f" ] && fail "$f is a link, so this session has no folder of its own to write in."; done; "$SANDBOX" -p ${quote(MKDIR_PROFILE)} -D DIR="$td" /bin/mkdir -p -m 700 -- "$tt/bin" "$tb/tmp" "$tb/cache" 2>/dev/null; [ -d "$tb/tmp" ] && [ ! -L "$tb/tmp" ] && T=$tb/tmp; export TMPDIR="$T/" CLAUDE_CODE_TMPDIR="$T" TMPPREFIX="$T/zsh" XDG_CACHE_HOME="$tb/cache" BUN_INSTALL_CACHE_DIR="$tb/cache/bun" npm_config_cache="$tb/cache/npm" YARN_CACHE_FOLDER="$tb/cache/yarn" PIP_CACHE_DIR="$tb/cache/pip" GOCACHE="$tb/cache/go-build" GOPATH="$tt/go" CARGO_HOME="$tt/cargo" BUN_INSTALL_BIN="$tt/bin" BUN_INSTALL_GLOBAL_DIR="$tt/bun" CARGO_INSTALL_ROOT="$tt" GOBIN="$tt/bin" DENO_INSTALL_ROOT="$tt" UV_TOOL_DIR="$tt/uv" UV_TOOL_BIN_DIR="$tt/bin" PIPX_HOME="$tt/pipx" PIPX_BIN_DIR="$tt/bin" PIPX_MAN_DIR="$tt/man" PATH="$tt/bin:\${PATH:-/usr/bin:/bin}"; { [ -n "\${NVM_DIR:-}" ] || [ -e "$H/.nvm/nvm.sh" ]; } || export NPM_CONFIG_PREFIX="$tt"; fi`;
  // (#168) The bots the owner let use Podman and Docker (`CONTAINER_BOTS_NAME`): one line each, a bot's folder or a project's.
  const f = Object.fromEntries(Object.entries(FOLDED).map(([key, name]) => [key, anyCase(name)])) as Record<
    keyof typeof FOLDED,
    string
  >;
  const containers = `A=; if [ -n "$k$q" ] && [ -f ${quote(plan.containers.allowed)} ]; then while IFS= read -r l || [ -n "$l" ]; do case "$l" in /?*) if [ -n "$k" ]; then [ "$o" = "$l" ] && A=1; else case "$w/" in "$l"/*) A=1 ;; esac; fi ;; esac; done < ${quote(plan.containers.allowed)}; fi; [ -n "$k$q" ] && [ -z "$A" ] && unset DOCKER_HOST CONTAINER_HOST`;
  const script = (claudeBinary: string, setup: string) => `#!/bin/sh
# Written by Kinbot (server/isolation-macos.mts); rewritten whenever "Isolate bots from Kinbot's secrets" is turned on.
# Runs Claude Code inside sandbox-exec with the profile beside it: Kinbot's secrets denied, and a bot's session writes only its own
# folders (docs/design/ISOLATION.md, "macOS").
SANDBOX=${quote(sandbox)}
PROFILE=${quote(profile)}
CLAUDE=${quote(claudeBinary)}
SETUP=${quote(setup)}
fail() { echo "kinbot-claude: $1" >&2; exit 126; }
holds() { [ "$1" = / ] && return 0; for h in "$H" "$w" "$d"; do case "$h/" in "$1"/*) return 0 ;; esac; done; return 1; }
N='
'
H=$(readlink -f -- "$HOME")
[ -x "$SANDBOX" ] || fail "sandbox-exec is not at $SANDBOX. Turn off \\"Isolate bots from Kinbot's secrets\\" in Settings."
[ -f "$PROFILE" ] && [ ! -L "$PROFILE" ] || fail "the sandbox profile $PROFILE is missing. Restart Kinbot, or turn off \\"Isolate bots from Kinbot's secrets\\" in Settings."
${CLAUDE_LOOKUP}${swappable.join("\n")}
${links.join("\n")}
${checks.join("\n")}
"$SANDBOX" -p '(version 1)(allow default)' /usr/bin/true >/dev/null 2>&1 \\
  || fail "sandbox-exec cannot start here (is Kinbot itself in a sandbox?). Turn off \\"Isolate bots from Kinbot's secrets\\" in Settings."
k=; o=; v=; q=; xw=; xj=; xt=; xg=; w=$(readlink -f -- "$PWD"); d=$(readlink -f -- ${quote(c.botsRoot)}) && [ -d "$d" ] && { ${inBot}; ${projectSession} }
K=owner; [ -n "$q" ] && K=project; [ -n "$k" ] && K=bot
${claudeFolderStep(relay, MAC_TIMEOUT)}
X=${NONE}; Y=${NONE}; [ -n "$k$q" ] && [ -n "$e" ] && { X=${quote(path.join(claudeDir, "projects"))}/$e; Y=${quote(caches)}/$e; mkdir -p -m 700 -- "$X" "$Y" 2>/dev/null; }
${own}
${containers}
# T3's git runs outside the sandbox in the folder a session starts in: its config, hooks and the files that point at another git folder.
rx() { printf %s "$1" | sed 's/[][\\.^$*+?(){}|]/\\\\&/g'; }
W=\${v:-\${xj:-\${xt:-${NONE}}}}
R="(($(rx "\${o:-${NONE}}")|$(rx "$W"))/\\.git|$(rx "\${xg:-${NONE}}"))"
# The folders in its git folders that hold a HEAD (the reflog, a worktree's, a remote's): kept in place, and never a repository.
D="(/logs|/worktrees/[^/]+(/logs)?|(/logs)?/refs/remotes/[^/]+)"
HR="^$R$D?/HEAD$"
# The names the rules below deny, in every spelling APFS takes for them (anyCase): the sandbox is not asked to fold them.
DF="(/${f.logs}|/${f.worktrees}/[^/]+(/${f.logs})?|(/${f.logs})?/${f.refs}/${f.remotes}/[^/]+)"
G="^$R(/(${f.config}|${f.configWorktree}|${f.commondir}|${f.hooks}|${f.modules})(/.*)?|/${f.worktrees}/[^/]+/(${f.commondir}|${f.gitdir}|${f.configWorktree})|$DF/${f.commondir})$"
KR="^$R($DF|/${f.worktrees}|(/${f.logs})?/${f.refs}(/${f.remotes})?)$"
# What each of those never holds, so git never takes it for a repository (it needs HEAD, objects and refs): none of them uses the name.
NR="^$R((/${f.logs}|/${f.worktrees}/[^/]+(/${f.logs})?)/(${f.objects}|${f.config})|(/${f.logs})?/${f.refs}/${f.remotes}/[^/]+/${f.refs})$"
# Another worktree's folder (its HEAD, index, rebase in progress: another session's branch) is not this session's, but for its
# reflog and the lock on its HEAD, which \`git gc\` and \`reflog expire --all\` take to prune it (a lock never becomes the HEAD: that
# is a write of HEAD). Its own is the one its \`.git\` file names (the folder's, locked).
ow=; if [ -f "$W/.git" ] && [ ! -L "$W/.git" ]; then gl=; IFS= read -r gl < "$W/.git" || :; case "$gl" in "gitdir: "*) gl=\${gl#gitdir: }; case "$gl" in /*) ;; *) gl="$W/$gl" ;; esac; ow=$(readlink -f -- "$gl") || ow= ;; esac; fi
WR="^$R/${f.worktrees}/[^/]+/"
WO="^($R/worktrees/[^/]+/(logs(/|$)|HEAD\\.lock$)|$(rx "\${ow:-${NONE}}")(/|$))"
# Those folders, and the ones on the way to them, the session neither makes nor removes (KR): one moved in whole would bring the names
# above with it. So they are made now, as git there needs them: the reflog's, each remote's in the config, the worktree's reflog.
mkgit() {
  [ -d "$1" ] && [ ! -L "$1" ] || return 0
  sed -n 's/^[[:space:]]*\\[remote "\\([A-Za-z0-9_][A-Za-z0-9._/-]*\\)"\\].*$/\\1/p' "$1/config" 2>/dev/null | {
    r=$1; set -- "$r/logs/refs/remotes" "$r/refs/remotes"
    case "$xw/" in "$r"/worktrees/?*/) set -- "$@" "$xw/logs" ;; esac
    while IFS= read -r n; do case "/$n/" in */./*|*/../*|*//*) ;; *) set -- "$@" "$r/refs/remotes/$n" "$r/logs/refs/remotes/$n" ;; esac; done
    "$SANDBOX" -p ${quote(MKDIR_PROFILE)} -D DIR="$r" /bin/mkdir -p -- "$@" 2>/dev/null
  }
}
[ -n "$k$q" ] && { mkgit "\${o:-${NONE}}/.git"; mkgit "$W/.git"; mkgit "\${xg:-${NONE}}"; }
${relay && attachments ? relayStep(relay, attachments, { timeout: MAC_TIMEOUT, mark: "export KINBOT_T3_TOOLS=1" }) : ""}
export KINBOT_ISOLATED=1 ${SETUP_MARK}="$SETUP/\${k:+bot}\${q:+project}/\${A:-hidden}"
exec "$SANDBOX" -f "$PROFILE" -D KIND="$K" -D BOT="\${o:-${NONE}}" -D WORK="$W" -D GITDIR="\${xg:-${NONE}}" -D TMP="$T" -D TRANSCRIPT="$X" -D CACHE="$Y" -D CONTAINERS="\${A:-0}" -D GITRX="$G" -D HEADRX="$HR" -D KEEPRX="$KR" -D NESTRX="$NR" -D WORKTREERX="$WR" -D OWNWORKTREERX="$WO" "$CLAUDE" "$@"
`;
  const text = [
    script("", ""),
    profileText,
    relay && existsSync(relay.script) ? readFileSync(relay.script, "utf8") : "",
  ];
  return script(claude, createHash("sha256").update(text.join("\0")).digest("hex").slice(0, 16));
}

/** The one `mkdir` of the wrapper's that writes in a bot's folder: inside a sandbox that writes nowhere else (`-D DIR`). */
const MKDIR_PROFILE =
  '(version 1)(allow default)(deny file-write* (subpath "/"))(allow file-write* (subpath (param "DIR")))';

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

// --- The gateway's helpers in a bot's folder: its git (#116) and the skills store's copy (#128) ---------------------------------

let found: { ok: boolean } | null = null;
/** The sandbox the gateway runs its helpers in, while bots are isolated: `sandbox-exec` on macOS (asked once), bubblewrap elsewhere. */
export function helperSandbox(platform: NodeJS.Platform = process.platform): string | null {
  if (platform !== "darwin") return findBwrap();
  found ??= { ok: sandboxExecStatus().ok };
  return found.ok ? SANDBOX_EXEC : null;
}

/**
 * The profile a helper of the gateway's runs in on macOS, as bubblewrap's arguments are on Linux (`gitSandboxArgs`, `sandboxArgs`):
 * nothing of the home folder is there but the bot's folder (writable) and `reads` (the runtime, the helper's code, the store's cache;
 * read-only); writes go only to the bot's folder and a temp folder of its own; no network, no daemon that acts for it. macOS rules
 * match real paths, so a link a bot swaps into its `.git` leads nowhere the helper may write, whatever wins the race.
 */
export function macHelperProfile({
  botDir,
  reads: binds,
  tmp,
  home = homedir(),
  userTmp = tmpdir(),
  network = false,
}: {
  botDir: string;
  reads: string[];
  tmp: string;
  /** (#296) A routine's check reaches the network, as the bot does; the git and skills helpers never do. */
  network?: boolean;
  home?: string;
  /** The user's own temp folder (`$TMPDIR`), where the helper's `tmp` is made. */
  userTmp?: string;
}): string {
  const h = canonicalPath(home);
  // Besides the home folder, what other programs of the user's leave for anyone: the shared temp folders and `/Users/Shared`. The
  // user's `$TMPDIR` whole, with its `C` (caches) beside it when it is the per-user `T` of `/var/folders`.
  const t = canonicalPath(userTmp);
  const userTemp = path.basename(t) === "T" && t.startsWith("/private/var/folders/") ? path.dirname(t) : t;
  const shared = unique([h, "/private/tmp", "/private/var/tmp", "/Users/Shared", userTemp]);
  const reads = unique([botDir, ...binds].map(canonicalPath));
  const parents = unique(
    reads.flatMap((file) => {
      const up: string[] = [];
      for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) up.push(dir);
      return up;
    }),
  );
  return [
    `(version 1)`,
    `(allow default)`,
    ...(network ? [] : [`(deny network*)`]),
    `(deny mach-lookup)`,
    rule(
      "allow mach-lookup",
      MAC_DAEMONS.map((name) => `(global-name ${str(name)})`),
    ),
    `(deny lsopen)`,
    `(deny appleevent-send)`,
    `(deny user-preference-write)`,
    `(deny signal (target others))`,
    `(deny signal (target pgrp))`,
    `(allow signal (target same-sandbox))`,
    rule("deny file-read*", shared.map(subpath)),
    rule("allow file-read*", [...reads.map(subpath), subpath(canonicalPath(tmp))]),
    rule("allow file-read-metadata", parents.map(literal)),
    `(deny file-write* (subpath "/"))`,
    rule("allow file-write*", [
      subpath(canonicalPath(botDir)),
      subpath(canonicalPath(tmp)),
      literal("/dev/null"),
      `(regex #"^/dev/fd/")`,
    ]),
    ``,
  ].join("\n");
}

/** Whether `name` (a wrapper's file name in `bin/`) is a profile of ours. */
export const isProfile = (name: string) => name.startsWith(WRAPPER_NAME) && name.endsWith(".sb");
export { CONTAINER_BOTS_NAME };

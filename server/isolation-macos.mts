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
import { homedir } from "node:os";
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
  relayStep,
} from "./isolation.mts";
import { claudeFolderStep } from "./own-files.mts";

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
  args: { bwrap: string; claude: string; plan: IsolationPlan; relay?: T3Relay; name: string; binDir: string },
): { script: string; profile?: string } {
  if (platform !== "darwin") return { script: renderWrapper(args) };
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
const literal = (file: string) => `(literal ${str(file)})`;
const subpath = (dir: string) => `(subpath ${str(dir)})`;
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
  const readOnlyDirs = unique([...c.readOnlyDirs, ...c.readOnlyDirs.flatMap((dir) => linkTargets(dir, h))]);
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
  // `.git` itself, so it can't be renamed away and replaced by a file that points T3's git at a folder of the bot's.
  const lockedOwn = (name: string) => [
    ...BOT_LOCKED_FILES.map((file) => at(name, `/${file}`)),
    at(name, "/.claude/settings.json"),
    at(name, "/.claude/settings.local.json"),
    at(name, "/.git"),
    under(name, "/.vscode"),
    under(name, "/.idea"),
  ];
  const otherBots = `(regex #"^${rx(c.botsRoot)}/[^/]+/(${[...BOT_LOCKED_FILES, ...BOT_SECRET_FILES].map(rx).join("|")})$")`;

  return [
    `(version 1)`,
    `;; Written by Kinbot (server/isolation-macos.mts) for "Isolate bots from Kinbot's secrets". docs/design/ISOLATION.md, "macOS".`,
    `(allow default)`,
    `(define (kind? name) (string=? (param "KIND") name))`,
    `(define (shared?) (or (kind? "bot") (kind? "project")))`,
    ``,
    `;; Every session: Kinbot's keys and tokens are not there, and what would undo the sandbox is read-only.`,
    rule("deny file-read* file-write*", [...hideFiles.map(literal), ...hideDirs.map(subpath)]),
    c.hideChildFiles.length
      ? rule(
          "deny file-read* file-write*",
          c.hideChildFiles.map((dir) => `(require-all (regex #"^${rx(dir)}/[^/]+$") (vnode-type REGULAR-FILE))`),
        )
      : "",
    rule(
      "deny file-read*",
      appStores.map((file) => (/\/(Cookies|Cookies-journal)$/.test(file) ? literal(file) : subpath(file))),
    ),
    rule("deny file-write*", [...readOnlyDirs.map(subpath), ...readOnlyFiles.map(literal), ...pins.map(literal)]),
    rule("allow file-write*", c.writableDirs.map(subpath)),
    ``,
    `;; A bot's session, and one in a project a bot was made from: no daemon that acts for it, no app it opens, no process but its own.`,
    `(if (shared?) (begin`,
    `  (deny mach-lookup)`,
    `  ${rule(
      "allow mach-lookup",
      MAC_DAEMONS.map((name) => `(global-name ${str(name)})`),
    )}`,
    `  (deny lsopen)`,
    `  (deny appleevent-send)`,
    `  (deny user-preference-write)`,
    `  (deny signal (target others))`,
    // Its process group is T3's too (T3 and every other session): measured, `others` alone lets a session kill them.
    `  (deny signal (target pgrp))`,
    `  (allow signal (target same-sandbox))`,
    `  ${rule("deny file-read* file-write*", sharedHidden.map(subpath))}`,
    `  ${rule(
      "deny network-outbound",
      sharedHidden.map((dir) => `(remote unix-socket (subpath ${str(dir)}))`),
    )}`,
    `  (allow file-read-metadata ${literal(inHome(".ssh"))})`,
    `  ${rule("allow file-read*", [literal(inHome(".ssh/known_hosts")), literal(inHome(".ssh/config"))])}`,
    `  ;; The other bots' tool config holds their bearers.`,
    `  (deny file-read* ${otherBots})`,
    `  ;; Writes: only the session's own folders, its temp folder and the Claude files that run nothing.`,
    `  (deny file-write* (subpath "/"))`,
    `  ${rule("allow file-write*", [
      sub("BOT"),
      sub("WORK"),
      sub("TMP"),
      sub("TRANSCRIPT"),
      sub("CACHE"),
      ...devices,
      ...CLAUDE_WRITABLE.map((name) => subpath(path.join(claude, name))),
      literal(inHome(".ssh/known_hosts")),
      subpath(inHome(".local/state/claude/locks")),
    ])}`,
    `  ;; What runs outside the sandbox from the session's folders: T3's git there, and the gateway's servers in .mcp.json.`,
    `  ${rule("deny file-write*", [...lockedOwn("BOT"), ...lockedOwn("WORK"), `(regex (param "GITRX"))`])}`,
    `  ;; Podman and Docker: their sockets start containers outside the sandbox, unless the owner let this bot use them.`,
    `  (if (not (string=? (param "CONTAINERS") "1")) (begin`,
    `    ${rule("deny file-read* file-write*", [...containerDirs.map(subpath), literal(darwinDockerSocket)])}`,
    `    ${rule("deny network-outbound", [...containerDirs.map((dir) => `(remote unix-socket (subpath ${str(dir)}))`), `(remote unix-socket (path-literal ${str(darwinDockerSocket)}))`])}))`,
    `))`,
    ``,
    `;; A bot's session: the bots' folder holds only its own and Kinbot's shared memory (read-only), and none of the other sessions'.`,
    `(if (kind? "bot") (begin`,
    `  ${rule("deny file-read* file-write*", [...botHidden.map(subpath), subpath(c.botsRoot), subpath(path.join(claude, "projects"))])}`,
    `  ${rule(
      "deny network-outbound",
      botHidden.map((dir) => `(remote unix-socket (subpath ${str(dir)}))`),
    )}`,
    `  ${rule("allow file-read-metadata", [literal(c.botsRoot), literal(c.appDir), literal(path.join(claude, "projects"))])}`,
    `  ${rule("allow file-read* file-write*", [sub("BOT"), sub("TRANSCRIPT")])}`,
    `  ${rule("allow file-read*", c.botAppFiles.map(literal))}`,
    `  ;; What was typed in every session: Claude adds to it, and doesn't read it back here.`,
    `  ${rule(
      "allow file-write-data",
      CLAUDE_APPEND_ONLY.map((name) => literal(path.join(claude, name))),
    )}`,
    `  ${rule("deny file-write*", [...lockedOwn("BOT"), `(regex (param "GITRX"))`])}`,
    `))`,
    ``,
    `;; A project's session: Kinbot's shared folder is read-only there.`,
    `(if (kind? "project") (deny file-write* ${subpath(c.appDir)}))`,
    ``,
  ]
    .filter((line) => line !== "  " && line !== "    ")
    .join("\n");
}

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
  const { inBot, projectSession } = sessionKindSteps(c);
  const { swappable, links, checks } = safetyChecks(c);
  const claudeDir = canonicalPath(plan.botClaude.dir);
  const caches = path.join(canonicalPath(plan.home), "Library/Caches/claude-cli-nodejs");
  const attachments = c.botKeepDirs.find(({ view }) => view === "attachments")?.dir;
  // (#159) A bot's own installs and caches go to its folder: everything else in the home folder is read-only for it.
  const own = `td=; if [ -n "$k" ]; then td=\${o:-$v}; elif [ -n "$q" ]; then td=$xj; fi; T=${NONE}; if [ -n "$td" ]; then tb=$td/${path.dirname(BOT_TOOLS_DIR)}; tt=$td/${BOT_TOOLS_DIR}; for f in "$tb" "$tt" "$tt/bin" "$tb/tmp" "$tb/cache"; do [ -L "$f" ] && fail "$f is a link, so this session has no folder of its own to write in."; done; mkdir -p -m 700 -- "$tt/bin" "$tb/tmp" "$tb/cache" 2>/dev/null; [ -d "$tb/tmp" ] && T=$(readlink -f -- "$tb/tmp"); export TMPDIR="$T/" CLAUDE_CODE_TMPDIR="$T" TMPPREFIX="$T/zsh" XDG_CACHE_HOME="$tb/cache" BUN_INSTALL_CACHE_DIR="$tb/cache/bun" npm_config_cache="$tb/cache/npm" YARN_CACHE_FOLDER="$tb/cache/yarn" PIP_CACHE_DIR="$tb/cache/pip" GOCACHE="$tb/cache/go-build" GOPATH="$tt/go" CARGO_HOME="$tt/cargo" BUN_INSTALL_BIN="$tt/bin" BUN_INSTALL_GLOBAL_DIR="$tt/bun" CARGO_INSTALL_ROOT="$tt" GOBIN="$tt/bin" DENO_INSTALL_ROOT="$tt" UV_TOOL_DIR="$tt/uv" UV_TOOL_BIN_DIR="$tt/bin" PIPX_HOME="$tt/pipx" PIPX_BIN_DIR="$tt/bin" PIPX_MAN_DIR="$tt/man" PATH="$tt/bin:\${PATH:-/usr/bin:/bin}"; { [ -n "\${NVM_DIR:-}" ] || [ -e "$H/.nvm/nvm.sh" ]; } || export NPM_CONFIG_PREFIX="$tt"; fi`;
  // (#168) The bots the owner let use Podman and Docker (`CONTAINER_BOTS_NAME`): one line each, a bot's folder or a project's.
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
k=; o=; v=; q=; xw=; xj=; w=$(readlink -f -- "$PWD"); d=$(readlink -f -- ${quote(c.botsRoot)}) && [ -d "$d" ] && { ${inBot}; ${projectSession} }
K=owner; [ -n "$q" ] && K=project; [ -n "$k" ] && K=bot
${claudeFolderStep(relay, MAC_TIMEOUT)}
X=${NONE}; Y=${NONE}; [ -n "$k$q" ] && [ -n "$e" ] && { X=${quote(path.join(claudeDir, "projects"))}/$e; Y=${quote(caches)}/$e; mkdir -p -m 700 -- "$X" "$Y" 2>/dev/null; }
${own}
${containers}
# T3's git runs outside the sandbox in the folder a session starts in: its config, hooks and the files that point at another git folder.
rx() { printf %s "$1" | sed 's/[][\\.^$*+?(){}|]/\\\\&/g'; }
G="^($(rx "\${o:-${NONE}}")|$(rx "\${v:-\${xj:-${NONE}}}"))/\\.git(/(config|commondir|hooks|modules)(/.*)?|/worktrees/[^/]+/(commondir|gitdir|config\\.worktree))$"
${relay && attachments ? relayStep(relay, attachments, { timeout: MAC_TIMEOUT, mark: "export KINBOT_T3_TOOLS=1" }) : ""}
export KINBOT_ISOLATED=1 ${SETUP_MARK}="$SETUP/\${k:+bot}\${q:+project}/\${A:-hidden}"
exec "$SANDBOX" -f "$PROFILE" -D KIND="$K" -D BOT="\${o:-${NONE}}" -D WORK="\${v:-\${xj:-${NONE}}}" -D TMP="$T" -D TRANSCRIPT="$X" -D CACHE="$Y" -D CONTAINERS="\${A:-0}" -D GITRX="$G" "$CLAUDE" "$@"
`;
  const text = [
    script("", ""),
    profileText,
    relay && existsSync(relay.script) ? readFileSync(relay.script, "utf8") : "",
  ];
  return script(claude, createHash("sha256").update(text.join("\0")).digest("hex").slice(0, 16));
}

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
}: {
  botDir: string;
  reads: string[];
  tmp: string;
  home?: string;
}): string {
  const h = canonicalPath(home);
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
    `(deny network*)`,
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
    `(deny file-read* ${subpath(h)})`,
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

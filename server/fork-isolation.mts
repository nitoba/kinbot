// fork: keeps a bot's agent away from Kinbot's own secrets (docs/design/ISOLATION.md).
// Two layers, both written by the gateway:
//   1. An OS wrapper (Linux, bubblewrap) around the `claude` binary T3 launches: the whole filesystem as it is, but
//      Kinbot's secrets are hidden and the files that would let a bot undo the wrapper are read-only.
//   2. Claude Code's own sandbox, switched on in each bot's `.claude/settings.local.json` (every OS).
// `isolationPlan` is the one list both layers read; nothing else in the codebase names a path to hide.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export const WRAPPER_NAME = "kinbot-claude";

export type IsolationPaths = {
  /** The user's home folder. */
  home: string;
  /** Kinbot's data folder (THREEBOT_HOME), where the vault and the tokens live. */
  threebotHome: string;
  /** The folder that holds the bots and the `.botapp` data folder. */
  botsRoot: string;
  vaultFile: string;
  vaultKeyFile: string;
  /** The T3 token file the gateway reads, when it isn't `<threebotHome>/t3-token`. */
  t3TokenFile?: string;
  /** T3's `userdata` folder. */
  t3Userdata?: string;
  /** The per-user runtime folder (`/run/user/<uid>`), where the session bus sockets are. */
  runtimeDir?: string;
  /** Claude's own folder, `~/.claude`. */
  claudeDir?: string;
  /** `~/.config`. */
  configDir?: string;
};

export type IsolationPlan = {
  /** Files that read as empty (`/dev/null` bound over them): Kinbot's keys and tokens, and the sockets that start a process outside the wrapper. */
  hideFiles: string[];
  /** Folders that read as empty. */
  hideDirs: string[];
  /** Read-only files. A file held read-only stays so only until something outside renames a new one over it. */
  readOnlyFiles: string[];
  /** Read-only folders: robust, a rename inside them from outside does not undo the mount. */
  readOnlyDirs: string[];
  /** Folders made writable again inside a read-only one. */
  writableDirs: string[];
};

const SHELL_FILES = [
  ".bashrc",
  ".bash_profile",
  ".bash_login",
  ".bash_logout",
  ".profile",
  ".zshrc",
  ".zshenv",
  ".zprofile",
  ".zlogin",
];

/**
 * The paths the wrapper hides or locks, and the paths Claude's sandbox denies. Plain strings: the wrapper tests for
 * each one when it runs, so a file made later (the vault key of a fresh install) is still covered once it exists.
 */
export function isolationPlan(p: IsolationPaths): IsolationPlan {
  const secrets = path.dirname(p.vaultKeyFile);
  const appDir = path.join(p.botsRoot, ".botapp");
  const claudeDir = p.claudeDir ?? path.join(p.home, ".claude");
  const configDir = p.configDir ?? path.join(p.home, ".config");
  const userdata = p.t3Userdata ?? path.join(p.home, ".t3", "userdata");
  const hideFiles = [
    p.vaultFile,
    p.vaultKeyFile,
    ...[
      ".bot-mcp-token",
      ".env",
      "t3-token",
      "executor-cloud-token",
      "transcription.json",
      "profiles.json",
      "personal-profile.json",
    ].map((name) => path.join(secrets, name)),
    ...(p.t3TokenFile ? [p.t3TokenFile] : []),
    ...["session-secret", "push.json", "access.json"].map((name) => path.join(appDir, name)),
    // The user bus starts units outside the wrapper (`systemd-run --user`), so a bot that reaches it leaves.
    ...(p.runtimeDir ? [path.join(p.runtimeDir, "bus")] : []),
  ];
  const hideDirs = [
    path.join(secrets, "bot-secrets"),
    path.join(secrets, "profiles"),
    path.join(appDir, "machines"),
    ...(p.runtimeDir ? [path.join(p.runtimeDir, "systemd")] : []),
  ];
  const readOnlyDirs = [
    path.join(p.threebotHome, "bin"),
    path.join(p.threebotHome, "runtime"),
    userdata,
    ...["hooks", "skills", "agents", "commands", "plugins"].map((name) => path.join(claudeDir, name)),
    path.join(configDir, "fish"),
    path.join(configDir, "systemd", "user"),
    path.join(configDir, "autostart"),
    path.join(configDir, "environment.d"),
  ];
  const readOnlyFiles = [
    path.join(p.threebotHome, "bin", WRAPPER_NAME),
    path.join(claudeDir, "settings.json"),
    ...SHELL_FILES.map((name) => path.join(p.home, name)),
    path.join(p.home, ".ssh", "authorized_keys"),
  ];
  // Bots write the files they hand to T3 here (t3_attachment_prepare_upload).
  const writableDirs = [path.join(userdata, "attachments")];
  return { hideFiles, hideDirs, readOnlyFiles, readOnlyDirs, writableDirs };
}

// ---- the wrapper ----------------------------------------------------------------------------------------------

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * The wrapper script. It builds bubblewrap's arguments in `$@` and `exec`s it, so the real binary's arguments and
 * stdio pass untouched. A shell function can't change the caller's `$@`, so each step is one line that puts its flags
 * in front of what is already there; the lines run last step first, which leaves the flags in plan order (a later
 * mount wins over an earlier one).
 */
export function renderWrapper({ bwrap, claude, plan }: { bwrap: string; claude: string; plan: IsolationPlan }): string {
  const steps: { test?: string; flags: string[] }[] = [
    ...plan.readOnlyDirs.map((dir) => ({ flags: ["--ro-bind-try", dir, dir] })),
    ...plan.readOnlyFiles.map((file) => ({ flags: ["--ro-bind-try", file, file] })),
    ...plan.writableDirs.map((dir) => ({ flags: ["--bind-try", dir, dir] })),
    ...plan.hideFiles.map((file) => ({ test: `-e ${quote(file)}`, flags: ["--dev-bind", "/dev/null", file] })),
    ...plan.hideDirs.map((dir) => ({ test: `-d ${quote(dir)}`, flags: ["--tmpfs", dir] })),
  ];
  const lines = steps
    .map(({ test, flags }) => `${test ? `[ ${test} ] && ` : ""}set -- ${flags.map(quote).join(" ")} "$@"`)
    .toReversed();
  return `#!/bin/sh
# Written by Kinbot (server/fork-isolation.mts); rewritten whenever "Isolate bots from Kinbot's secrets" is turned on.
# Runs Claude Code inside bubblewrap: the filesystem as it is, except what Kinbot hides or locks (docs/design/ISOLATION.md).
BWRAP=${quote(bwrap)}
CLAUDE=${quote(claude)}
fail() { echo "kinbot-claude: $1" >&2; exit 126; }
[ -x "$BWRAP" ] || fail "bubblewrap is not at $BWRAP. Install it or turn off \\"Isolate bots from Kinbot's secrets\\" in Settings."
[ -x "$CLAUDE" ] || fail "Claude Code is not at $CLAUDE."
"$BWRAP" --die-with-parent --dev-bind / / --unshare-pid --proc /proc -- true >/dev/null 2>&1 \\
  || fail "bubblewrap cannot start here (unprivileged user namespaces may be off). Turn off \\"Isolate bots from Kinbot's secrets\\" in Settings."
set -- -- "$CLAUDE" "$@"
${lines.join("\n")}
set -- --die-with-parent --dev-bind / / --unshare-pid --proc /proc --setenv KINBOT_ISOLATED 1 "$@"
exec "$BWRAP" "$@"
`;
}

/** The first `bwrap` on `searchPath`, then /usr/bin. */
export function findBwrap(searchPath: string = process.env.PATH ?? ""): string | null {
  for (const dir of [...searchPath.split(path.delimiter), "/usr/bin"]) {
    const candidate = path.join(dir, "bwrap");
    if (dir && existsSync(candidate)) return candidate;
  }
  return null;
}

export type BwrapStatus = { ok: true; bwrap: string } | { ok: false; reason: string };
const BWRAP_HELP =
  "Install bubblewrap (Fedora: `sudo dnf install bubblewrap`, Debian and Ubuntu: `sudo apt install bubblewrap`, " +
  "Arch: `sudo pacman -S bubblewrap`). Where it is installed but cannot start (`bwrap: setting up uid map: " +
  "Permission denied`), unprivileged user namespaces are off: Ubuntu 24.04 needs " +
  "`sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`.";

/** Whether this machine can run the wrapper: Linux, `bwrap` there, and it starts with the wrapper's own flags. */
export function bwrapStatus(platform: NodeJS.Platform = process.platform, searchPath?: string): BwrapStatus {
  if (platform !== "linux") return { ok: false, reason: "The wrapper needs bubblewrap, which is Linux only." };
  const bwrap = findBwrap(searchPath);
  if (!bwrap) return { ok: false, reason: `bwrap is not installed. ${BWRAP_HELP}` };
  let run: ReturnType<typeof spawnSync>;
  try {
    run = spawnSync(
      bwrap,
      ["--die-with-parent", "--dev-bind", "/", "/", "--unshare-pid", "--proc", "/proc", "--", "true"],
      { encoding: "utf8" },
    );
  } catch (error) {
    // A process that may not start another one (Node's permission model) can't run the wrapper either.
    return { ok: false, reason: `${bwrap} could not be started (${(error as Error).message}).` };
  }
  if (run.status === 0) return { ok: true, bwrap };
  const said = String(run.stderr || run.error?.message || `exit ${run.status}`).trim();
  return { ok: false, reason: `${bwrap} cannot start a sandbox (${said}). ${BWRAP_HELP}` };
}

/**
 * The `claude` T3 would launch, as an absolute path that survives updates: the binary path set in T3 if any, else the
 * first `claude` on PATH or in the usual folders. The link is kept (never the versioned folder it points into).
 */
export function resolveClaude({
  configured,
  searchPath = process.env.PATH ?? "",
  home,
}: {
  configured?: string | null;
  searchPath?: string;
  home: string;
}): string | null {
  if (configured && path.isAbsolute(configured) && existsSync(configured)) return configured;
  const dirs = [
    ...searchPath.split(path.delimiter),
    path.join(home, ".local", "bin"),
    "/usr/local/bin",
    "/opt/homebrew/bin",
    "/usr/bin",
  ];
  for (const dir of dirs) {
    const candidate = path.join(dir, "claude");
    if (dir && path.isAbsolute(dir) && existsSync(candidate)) return candidate;
  }
  return null;
}

/** Writes the wrapper atomically (mode 0755) and returns its path. */
export function installWrapper({ binDir, script }: { binDir: string; script: string }): string {
  mkdirSync(binDir, { recursive: true });
  const target = path.join(binDir, WRAPPER_NAME);
  const temporary = `${target}.${process.pid}.tmp`;
  writeFileSync(temporary, script, { mode: 0o755 });
  chmodSync(temporary, 0o755);
  renameSync(temporary, target);
  return target;
}

// ---- Claude's own sandbox -------------------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const union = (existing: unknown, added: string[]) => [
  ...new Set([...(Array.isArray(existing) ? existing.filter((item) => typeof item === "string") : []), ...added]),
];

/** A path in Claude's permission rules: `//` and then the path from the filesystem root, as the rules spell an absolute one. */
export const ruleAbsolute = (file: string) => {
  const slashed = file.replaceAll("\\", "/");
  return slashed.startsWith("/") ? `/${slashed}` : `//${slashed}`;
};

/**
 * What goes in a bot's `.claude/settings.local.json`: Claude's sandbox on, no way out of it, and the secrets and its
 * own settings denied to its tools. Merged into `current`, never replacing it: the user's keys stay, lists are
 * unions, and running it twice changes nothing. Network is left as Claude has it (open through its proxy). The
 * folder the bot works in sits inside THREEBOT_HOME unless BOTS_ROOT is set, so the secrets are denied by path
 * rather than the whole data folder, which would take the bot's own files with it.
 */
export function hardenClaudeSettings(
  current: unknown,
  { plan, botDir }: { plan: IsolationPlan; botDir: string },
): Record<string, unknown> {
  const settings: Record<string, unknown> = isRecord(current) ? { ...current } : {};
  const sandbox: Record<string, unknown> = isRecord(settings.sandbox) ? { ...settings.sandbox } : {};
  const filesystem: Record<string, unknown> = isRecord(sandbox.filesystem) ? { ...sandbox.filesystem } : {};
  const permissions: Record<string, unknown> = isRecord(settings.permissions) ? { ...settings.permissions } : {};
  const secrets = [...plan.hideFiles, ...plan.hideDirs];
  filesystem.denyRead = union(filesystem.denyRead, secrets);
  settings.sandbox = {
    ...sandbox,
    enabled: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: true,
    filesystem,
  };
  permissions.deny = union(permissions.deny, [
    "Edit(/.claude/**)",
    `Edit(${ruleAbsolute(path.join(botDir, ".claude"))}/**)`,
    ...secrets.map((secret) => `Read(${ruleAbsolute(secret)}${plan.hideDirs.includes(secret) ? "/**" : ""})`),
  ]);
  settings.permissions = permissions;
  return settings;
}

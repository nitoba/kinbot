// The runtime the gateway runs on, chosen in one place (docs/design/BUN.md, slices 2 and 7). Bun is the default;
// `--runtime` and KINBOT_RUNTIME pick Node (the way back) for what is written to disk (the systemd unit, the
// launchd plist, the Windows .cmd and Antigravity's mcp_config.json).
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { replaceFileSync } from "./fork-safe-write.mts";

export const RUNTIMES = ["node", "bun"] as const;
export type RuntimeName = (typeof RUNTIMES)[number];
export const DEFAULT_RUNTIME: RuntimeName = "bun";
export const RUNTIME_ENV = "KINBOT_RUNTIME";

const isRuntime = (value: string): value is RuntimeName => (RUNTIMES as readonly string[]).includes(value);

/**
 * The runtime asked for, or undefined when nothing asks. `flag` is a `--runtime` value (it wins), then
 * KINBOT_RUNTIME. A value that is not a runtime throws; it never falls back to Node, because a typo
 * that quietly installs the other runtime is worse than an error.
 */
export function requestedRuntime(
  flag?: string | boolean,
  env: Record<string, string | undefined> = process.env,
): RuntimeName | undefined {
  if (flag !== undefined) {
    if (typeof flag !== "string") throw new Error(`--runtime needs a value: ${RUNTIMES.join(" or ")}.`);
    return parseRuntime(flag, "--runtime");
  }
  const fromEnv = env[RUNTIME_ENV];
  return fromEnv?.trim() ? parseRuntime(fromEnv, RUNTIME_ENV) : undefined;
}

function parseRuntime(value: string, source: string): RuntimeName {
  const name = value.trim().toLowerCase();
  if (isRuntime(name)) return name;
  throw new Error(`Unknown runtime "${value}" in ${source}. Use ${RUNTIMES.join(" or ")}.`);
}

/** THREEBOT_HOME/runtime-choice: the runtime someone asked for on purpose, one word. The service reads it as KINBOT_RUNTIME. */
export const runtimeChoiceFile = (home: string) => path.join(home, "runtime-choice");

/** The recorded choice, or undefined when there is none or the file says something else. */
export function readRuntimeChoice(home: string): RuntimeName | undefined {
  try {
    const name = readFileSync(runtimeChoiceFile(home), "utf8").trim().toLowerCase();
    return isRuntime(name) ? name : undefined;
  } catch {
    return undefined;
  }
}

/** Record a runtime chosen on purpose (`--runtime`, KINBOT_RUNTIME, `install.sh --runtime`), so an automatic move to the default never undoes it. */
export function writeRuntimeChoice(home: string, name: RuntimeName): void {
  mkdirSync(home, { recursive: true });
  replaceFileSync(runtimeChoiceFile(home), `${name}\n`);
}

/**
 * The runtime an installed service file runs (systemd unit, launchd plist or Windows .cmd), or undefined when the
 * text names neither. Only the executable counts: a path like `~/.bun/bin/node` is Node.
 */
export function runtimeInServiceFile(text: string): RuntimeName | undefined {
  const exec = executableInServiceFile(text);
  if (!exec) return undefined;
  const name = path
    .basename(exec.replace(/\\/g, "/"))
    .toLowerCase()
    .replace(/\.exe$/, "");
  return isRuntime(name) ? name : undefined;
}

/** The executable an installed service file runs (systemd unit, launchd plist or Windows .cmd), unquoted. */
export function executableInServiceFile(text: string): string | undefined {
  const exec =
    /^ExecStart=("(?:[^"\\]|\\.)*"|\S+)/m.exec(text)?.[1] ??
    /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(text)?.[1] ??
    /^"([^"]+)"[^\r\n]* serve >> /m.exec(text)?.[1];
  return exec?.replace(/^"|"$/g, "") || undefined;
}

/**
 * The Node an installed service file already runs, when it is still there and is a stable path: a reinstall keeps it
 * instead of following whichever `node` PATH shows first today (an fnm shell shows another one every time). Undefined
 * for Bun, for a file that runs something else, and for a path that is per-shell or gone.
 */
export function keptNode(text: string, exists: (file: string) => boolean = existsSync): string | undefined {
  const exec = executableInServiceFile(text);
  return exec && runtimeInServiceFile(text) === "node" && !isShimPath(exec) && exists(exec) ? exec : undefined;
}

/** The runtime this process runs on. */
export const currentRuntime = (versions: Record<string, string | undefined> = process.versions): RuntimeName =>
  versions.bun ? "bun" : "node";

/** Flags the service puts between the runtime and the CLI. Node needs none. */
export function runtimeArgs(name: RuntimeName): string[] {
  // Bun also loads .env, .env.local and .env.<NODE_ENV> from the working directory (the service's
  // THREEBOT_HOME); the CLI reads THREEBOT_HOME/.env itself, and Node reads nothing else.
  return name === "bun" ? ["--no-env-file"] : [];
}

/** The flag that loads a module before the entry file: Node calls it `--import`, Bun `--preload`. */
export const preloadFlag = (name: RuntimeName): string => (name === "bun" ? "--preload" : "--import");

const binaryNames = (name: RuntimeName, platform: NodeJS.Platform) =>
  platform === "win32" ? [`${name}.exe`, name] : [name, `${name}.exe`];

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

/**
 * A path that only means something in one shell, or that a version manager points somewhere else: never written to a
 * launcher, a service file or a config. fnm's per-shell folder is wiped at reboot, the others are links or shims that
 * follow the project or the active version. What they resolve to is the real binary.
 */
const SHIM_DIRS = [
  /fnm_multishells[\\/]/,
  /[\\/]\.nvm[\\/]current[\\/]/,
  /[\\/]\.volta[\\/]bin[\\/]/,
  /[\\/]\.asdf[\\/]shims[\\/]/,
  /[\\/]mise[\\/]shims[\\/]/,
  /[\\/]\.nodenv[\\/]shims[\\/]/,
];
/**
 * fork (#84): vite-plus. Its `bin/bun` and `bin/node` are links to its own `vp`, which picks a version by folder and HOME (and
 * downloads it, about 300 MB, for every new HOME); what it runs is under `package_manager/bun/<v>` or `js_runtime/node/<v>`,
 * which goes away when it switches versions. Its home is `~/.vite-plus` by default, VITE_PLUS_HOME when that is set, or an XDG
 * `share/vite-plus`; only vite-plus's own layout in it counts, so a project folder that happens to be named vite-plus doesn't.
 */
const SEP = String.raw`[\\/]`;
const VITE_PLUS_HOME_DIR = String.raw`(?:\.vite-plus|share${SEP}vite-plus)`;
// What vite-plus keeps in its home: its links, the runtimes it downloads, and each of its own versions (`current` links to one).
const VITE_PLUS_ENTRY = String.raw`(?:bin|package_manager|js_runtime|current|\d[^\\/]*)${SEP}`;
// The ones named after a version, which go away when vite-plus switches.
const VITE_PLUS_VERSIONED = String.raw`(?:package_manager|js_runtime|\d[^\\/]*)(?:${SEP}|$)`;
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The part of `file` after VITE_PLUS_HOME (starting with a separator), or null when it is outside it or none is set. */
function underVitePlusHome(file: string, env: Record<string, string | undefined>): string | null {
  const home = env.VITE_PLUS_HOME?.trim().replace(/[\\/]+$/, "");
  if (!home) return null;
  const m = new RegExp(`^${escapeRe(home)}(${SEP}.*)$`).exec(file);
  return m ? m[1] : null;
}
const inVitePlusHome = (file: string, entry: string, env: Record<string, string | undefined>) => {
  if (new RegExp(`${SEP}${VITE_PLUS_HOME_DIR}${SEP}${entry}`).test(file)) return true;
  const rest = underVitePlusHome(file, env);
  return rest !== null && new RegExp(`^${SEP}${entry}`).test(rest);
};
const VP_NAMES = ["vp", "vp.exe"];
/** vite-plus's own `vp`, or a file inside its home's layout. */
const inVitePlusLayout = (file: string, env: Record<string, string | undefined>) =>
  VP_NAMES.includes(path.basename(file)) || inVitePlusHome(file, VITE_PLUS_ENTRY, env);
const isLink = (file: string) => {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
};
/**
 * A file vite-plus owns: its `vp`, inside its home's layout, or next to its `vp` in a home moved anywhere else. A `vp` beside a file
 * counts only in that home's layout (the runtimes it downloads beside `bin`), or when the file is a link into vite-plus (its `bun`
 * and `node` link to `vp`): `bun add -g vite-plus` and `npm i -g vite-plus` also put a `vp` next to a real Bun or Node.
 */
export function isVitePlusPath(file: string, env: Record<string, string | undefined> = process.env): boolean {
  if (inVitePlusLayout(file, env)) return true;
  const dir = path.dirname(file);
  if (dir === file || !VP_NAMES.some((name) => existsSync(path.join(dir, name)))) return false;
  const home = path.dirname(dir);
  if (["package_manager", "js_runtime"].some((entry) => existsSync(path.join(home, entry)))) return true;
  const target = isLink(file) ? real(file) : null;
  return target !== null && inVitePlusLayout(target, env);
}
export const isShimPath = (file: string, env: Record<string, string | undefined> = process.env): boolean =>
  SHIM_DIRS.some((re) => re.test(file)) || isVitePlusPath(file, env);
/** A folder that disappears at reboot (fnm's per-shell one): it is left out of a service's PATH too. */
export const isVanishingDir = (dir: string): boolean => /fnm_multishells([\\/]|$)/.test(dir);
/**
 * fork (#84, L6): a folder named after one version of a tool, which goes away when that tool updates: vite-plus's Bun and Node
 * (`package_manager/bun/1.4.5/...`, `js_runtime/node/26.14.0/bin`) and T3 Code's own `runtime/versions/<version>`. A service's
 * PATH is written once, so such a folder in it would go stale; the tool's stable folder (vite-plus's `bin`) is kept.
 */
export const isVersionedDir = (dir: string, env: Record<string, string | undefined> = process.env): boolean =>
  inVitePlusHome(dir, VITE_PLUS_VERSIONED, env) || /[\\/]runtime[\\/]versions[\\/]\d[^\\/]*(?:[\\/]|$)/.test(dir);

/** The oldest Bun Kinbot was measured on (docs/design/BUN.md, "Bun fixo"). */
export const MIN_BUN = [1, 4, 4] as const;

/** True when `version` (what `bun --version` prints) is at least MIN_BUN. A prerelease of the minimum is older than it. */
export function bunIsNewEnough(version: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(version.trim());
  if (!m) return false;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3])];
  for (let i = 0; i < 3; i++) if (parts[i] !== MIN_BUN[i]) return parts[i] > MIN_BUN[i];
  return !m[4].startsWith("-");
}

/** The version `bin --version` prints, or null when it can't run. */
function versionOf(bin: string): string | null {
  try {
    return execFileSync(bin, ["--version"], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export type StableRuntimeOptions = {
  /** The running binary. Default: process.execPath. */
  execPath?: string;
  pathEnv?: string;
  platform?: NodeJS.Platform;
  /** The runtime `execPath` is. Default: whichever this process runs on. */
  current?: RuntimeName;
  /** Where Bun's own installer puts it when it isn't on PATH. Default: BUN_INSTALL or ~/.bun. */
  bunInstall?: string;
  /** What `bun --version` prints for a binary; null when it can't run. */
  bunVersion?: (bin: string) => string | null;
};

/**
 * The path to write for a runtime: the PATH entry, not the versioned folder it resolves to, which
 * disappears when Homebrew or nvm upgrades it (/opt/homebrew/bin/node, not Cellar/node/26.0.0).
 * When `name` is the runtime running now, that is the PATH entry for this same binary. Otherwise it
 * is the first `name` on PATH that is not this process's own binary (Bun puts a `node` link to
 * itself in a temporary folder of PATH while it runs scripts), then Bun's own install folder.
 * A per-shell entry (fnm's fnm_multishells, nvm's `current`, a Volta, asdf, mise or nodenv shim) is never the answer:
 * it is replaced by what it resolves to, or by this process's own binary, which is already the real one.
 * Throws when there is none; it never hands back a different runtime.
 */
export function stableRuntime(name: RuntimeName, options: StableRuntimeOptions = {}): string {
  const execPath = options.execPath ?? process.execPath;
  const platform = options.platform ?? process.platform;
  const own = real(execPath);
  const sameRuntime = name === (options.current ?? currentRuntime());
  const dirs = (options.pathEnv ?? process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  let resolved: string | undefined; // a per-shell entry's real binary, used when no stable entry exists
  for (const dir of dirs) {
    for (const binary of binaryNames(name, platform)) {
      const candidate = path.join(dir, binary);
      if (!existsSync(candidate)) continue;
      const target = real(candidate);
      if (!(sameRuntime ? target === own : target !== own)) continue;
      if (!isShimPath(candidate)) return candidate;
      if (target && !isShimPath(target)) resolved ??= target;
    }
  }
  const root = options.bunInstall ?? process.env.BUN_INSTALL ?? path.join(homedir(), ".bun");
  const installed = path.join(root, "bin", platform === "win32" ? "bun.exe" : "bun");
  if (sameRuntime) {
    // fork (#84): a Bun a version manager runs from a versioned folder (vite-plus's) goes away when it switches: Bun's own install,
    // when it is new enough, is the one to write. With none, this binary is still the only answer.
    if (name === "bun" && isShimPath(execPath) && existsSync(installed)) {
      const version = (options.bunVersion ?? versionOf)(installed);
      if (version && bunIsNewEnough(version)) return installed;
    }
    return execPath;
  }
  if (resolved) return resolved;
  if (name === "bun" && existsSync(installed)) return installed;
  throw new Error(
    name === "bun"
      ? "Couldn't find bun on PATH or in ~/.bun/bin. Install it from https://bun.sh, or use --runtime node."
      : "Couldn't find node on PATH. Install Node.js 22.18 or newer, or use --runtime bun.",
  );
}

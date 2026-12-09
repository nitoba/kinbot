// Names Kinbot used while it was still called Threebot, and the one rule for reading them: the new name first,
// the old one as a fallback, with a note once. Everything that has to know a legacy name imports it from here, so
// the rename doesn't leave `threebot` scattered through the code (docs/self-hosting.md, "Coming from Threebot").
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** The last release that still names everything Threebot: its data folder, its service, its archive, its database. */
export const LAST_LEGACY_VERSION = "0.2.0";

export const HOME_DIR_NAME = ".kinbot";
export const LEGACY_HOME_DIR_NAME = ".threebot";
export const LEGACY_ENV_PREFIX = "THREEBOT_";
export const ENV_PREFIX = "KINBOT_";
/** The launcher the installer still writes beside `kinbot`: it runs the same program and says it is going away. */
export const LEGACY_LAUNCHER = "threebot";
export const LEGACY_SYSTEMD_UNIT = "threebot.service";
export const LEGACY_LAUNCHD_LABEL = "tools.threebot.gateway";
export const LEGACY_WINDOWS_TASK = "ThreebotGateway";
export const LEGACY_DB_FILE = "threebot.db";
export const DB_FILE = "kinbot.db";
export const LEGACY_ARCHIVE_PREFIX = "threebot-";
export const LEGACY_WINDOWS_RUNNER = "threebot-serve.cmd";

/** Whether a release at `version` was built before the rename, so it reads `threebot.db` and `THREEBOT_*`. */
export function usesLegacyLayout(version: string): boolean {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-.+)?$/.exec(String(version));
  const last = /^(\d+)\.(\d+)\.(\d+)$/.exec(LAST_LEGACY_VERSION)!;
  if (!m) return false;
  for (let i = 1; i <= 3; i++) if (Number(m[i]) !== Number(last[i])) return Number(m[i]) < Number(last[i]);
  return true; // 0.2.0 itself, and its previews
}

/** `THREEBOT_X` for `KINBOT_X`, or null for a name that isn't a Kinbot setting. */
export function legacyEnvName(name: string): string | null {
  return name.startsWith(ENV_PREFIX) ? LEGACY_ENV_PREFIX + name.slice(ENV_PREFIX.length) : null;
}

/** Settings that are never copied from their legacy name: the home folder has a rule of its own (`resolveHome`). */
const NOT_ADOPTED = new Set(["THREEBOT_HOME"]);

/**
 * Copies each `THREEBOT_X` the environment has to `KINBOT_X`, unless `KINBOT_X` is set: the new name wins. Returns the
 * legacy names it used. Runs first in every entry point, so the rest of the code only ever reads `KINBOT_*`.
 */
export function adoptLegacyEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const used: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith(LEGACY_ENV_PREFIX) || NOT_ADOPTED.has(key) || value === undefined) continue;
    const next = ENV_PREFIX + key.slice(LEGACY_ENV_PREFIX.length);
    if (env[next] === undefined) {
      env[next] = value;
      used.push(key);
    }
  }
  return used;
}

export type EnvSource = Record<string, string | undefined>;

/** A setting by its Kinbot name, falling back to the Threebot one (for code that is handed an environment of its own). */
export function readSetting(env: EnvSource, name: string): string | undefined {
  const legacy = legacyEnvName(name);
  return env[name] ?? (legacy ? env[legacy] : undefined);
}

/** Where the names already noted are kept, so a restart doesn't repeat the note. */
export const legacyEnvNoteFile = (home: string) => path.join(home, ".legacy-env-noted");

/**
 * The one-time note for each legacy setting in use: written to the log the first time it is seen and not again.
 * `used` is what `adoptLegacyEnv` returned (plus THREEBOT_HOME when the home folder came from it).
 */
export function noteLegacyEnv(home: string, used: string[], log: (line: string) => void): string[] {
  if (!used.length) return [];
  const file = legacyEnvNoteFile(home);
  let noted: string[] = [];
  try {
    noted = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    /* none yet */
  }
  const fresh = used.filter((name) => !noted.includes(name));
  if (!fresh.length) return [];
  for (const name of fresh)
    log(
      `${name} still works, but is deprecated: set ${ENV_PREFIX}${name.slice(LEGACY_ENV_PREFIX.length)} instead. (This is said once.)`,
    );
  try {
    mkdirSync(home, { recursive: true });
    writeFileSync(file, JSON.stringify([...noted, ...fresh]) + "\n");
  } catch {
    /* a note that can't be remembered is said again next time */
  }
  return fresh;
}

export type HomeChoice = {
  /** The folder Kinbot's data lives in. */
  home: string;
  /** `~/.kinbot` is wanted and `~/.threebot` may have to move to it (`ensureHome`). */
  isDefault: boolean;
  /** The default folders, for the move. */
  target: string;
  legacy: string;
  /** THREEBOT_HOME named the folder (and KINBOT_HOME did not). */
  fromLegacyEnv: boolean;
};

const same = (a: string, b: string) => path.resolve(a) === path.resolve(b);

/**
 * Which folder holds Kinbot's data. KINBOT_HOME wins; THREEBOT_HOME is the fallback. A value that is the default folder
 * (`~/.kinbot`, or `~/.threebot` written by an old service unit or launcher) means "the default", which moves to
 * `~/.kinbot` once; any other value is a folder somebody chose, and is used as it is. A value of KINBOT_HOME that
 * names `~/.threebot` is a choice to stay there (the way out when the move is refused).
 */
export function resolveHome(env: EnvSource = process.env, osHome: string = homedir()): HomeChoice {
  const target = path.join(osHome, HOME_DIR_NAME);
  const legacy = path.join(osHome, LEGACY_HOME_DIR_NAME);
  const kinbot = env.KINBOT_HOME?.trim();
  const threebot = env.THREEBOT_HOME?.trim();
  const base = { target, legacy };
  if (kinbot) {
    return { ...base, home: kinbot, isDefault: same(kinbot, target), fromLegacyEnv: false };
  }
  if (threebot) {
    const isDefault = same(threebot, legacy) || same(threebot, target);
    return { ...base, home: isDefault ? target : threebot, isDefault, fromLegacyEnv: true };
  }
  return { ...base, home: target, isDefault: true, fromLegacyEnv: false };
}

/**
 * The folder to read before the move has run (a command that only looks): the new one when it is there, the old one
 * when only that is, else the new one.
 */
export function homeForReading(choice: HomeChoice): string {
  if (!choice.isDefault) return choice.home;
  return existsSync(choice.target) || !existsSync(choice.legacy) ? choice.target : choice.legacy;
}

const realOrResolved = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** Whether two paths are the same folder: as written, or once links are resolved (`~/.threebot` is a link to `~/.kinbot`). */
export function sameFolder(a: string | undefined | null, b: string | undefined | null): boolean {
  if (!a || !b) return false;
  return a === b || realOrResolved(a) === realOrResolved(b);
}

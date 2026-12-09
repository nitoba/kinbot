// Shared by the pieces of `kinbot import-threebot` (fork-import-threebot.mts): what it is handed, what it records, and the small
// looks at the disk and at systemd that several steps make.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { safeGit } from "./fork-safe-git.mts";
import { isInside, lstatOrNull } from "./fork-import-home.mts";
import { type Dependent } from "./fork-import-service.mts";
import { type T3Change, type T3Manual, type T3Port } from "./fork-import-t3.mts";
import { replaceFileSync } from "./fork-safe-write.mts";
import type { run } from "./release.mts";

export type Exec = typeof run;

export const readJson = (file: string): Record<string, any> | null => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** The text of a file, or "" when it can't be read. */
export const readFileSyncOr = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

export const MARKER = ".import-threebot.json";
export const OLD_DB = "threebot.db";
export const NEW_DB = "kinbot.db";
export const LAUNCHER_HEADER = "Written by the Kinbot installer";

// ---------- what an old install is ----------

export type Ready = {
  ok?: boolean;
  t3?: { connected?: boolean };
  bots?: { total?: number; listed?: number | null };
  problems?: string[];
  product?: string | null;
};

export type ImportDeps = {
  osHome: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  say: (line: string) => void;
  /** Asks a yes/no question (answered yes for `--yes`, no without a terminal). */
  confirm: (question: string) => Promise<boolean>;
  exec: Exec;
  now?: () => Date;
  /** Bun on this machine, with the checks `kinbot service migrate` makes (never a version manager's shim). */
  bun: () => { path: string; version: string } | null;
  /** The release this command runs from, installed as the new runtime. */
  release: { root: string; version: string };
  /** Connects to T3 Code with the token the old install saved. Throws when T3 doesn't answer. */
  t3: () => Promise<T3Port>;
  /** `/api/health/ready` on this machine, joined with the product `/api/health` names; null when nothing answers. */
  ready: (port: number) => Promise<Ready | null>;
  t3Dir: string;
  binDir: string;
  claudeDir: string;
  /** Put back what a run that stopped (or was cut) changed, instead of going on. */
  rollbackOnly?: boolean;
  /** Called before each step: a test throws `Interrupted` here to cut the run. */
  before?: (step: string) => void | Promise<void>;
  verifyMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Installs the server's dependencies in a release that hasn't any (the network); a test passes a stub. */
  installDeps?: (serverDir: string, bun: string) => Promise<void>;
};

export class Interrupted extends Error {}
/** The import stopped on purpose, with something for the person to do; nothing is undone. */
export class NeedsPerson extends Error {}
/** The import refused before it changed anything. */
export class Refused extends Error {}

export type Undo = {
  oldWasRunning?: boolean;
  oldWasEnabled?: boolean;
  dependentsRunning?: string[];
  runtime?: { current: string | null; previous: string | null; choice: string | null; createdVersion: string | null };
  t3?: T3Change[];
  launchers?: string[];
  started?: boolean;
  unitWritten?: boolean;
  keys?: boolean;
  transcripts?: boolean;
  db?: boolean;
  home?: boolean;
  paths?: boolean;
};

export type Marker = {
  schema: 1;
  status: "running" | "done" | "rolled-back" | "rollback-failed";
  startedAt: string;
  finishedAt?: string;
  oldHome: string;
  newHome: string;
  backupDir: string;
  steps: string[];
  undo: Undo;
  expect: { bots: number; rooms: number };
  /** Your units that named the old one, as they were: saved when the run began, since they are changed on the way. */
  dependents: Dependent[];
  manual: T3Manual[];
  notes: string[];
};

export const markerIn = (home: string) => path.join(home, MARKER);

export function readMarker(oldHome: string, newHome: string): Marker | null {
  for (const home of [newHome, oldHome]) {
    const found = readJson(markerIn(home));
    if (found?.schema === 1) return found as Marker;
  }
  return null;
}

/**
 * Why a marker can't be believed, or null. It sits in a folder bots may write, and a run that resumes or goes back acts on what it
 * says (files to write, a folder to remove), so every path in it must be where this command would have put it.
 */
export function markerProblem(marker: Marker, { osHome, unitDir }: { osHome: string; unitDir: string }): string | null {
  const oldHome = path.join(osHome, ".threebot");
  const newHome = path.join(osHome, ".kinbot");
  if (marker.oldHome !== oldHome || marker.newHome !== newHome)
    return "it names other folders than ~/.threebot and ~/.kinbot";
  if (path.dirname(marker.backupDir) !== osHome || !path.basename(marker.backupDir).startsWith("kinbot-import-backup-"))
    return "its backup folder isn't a kinbot-import-backup-* folder in your home";
  for (const item of marker.dependents ?? [])
    if (!isInside(unitDir, item.file) || path.relative(unitDir, item.file).startsWith(".."))
      return `it names a unit file outside ${unitDir}`;
  const created = marker.undo?.runtime?.createdVersion;
  if (created && path.dirname(created) !== path.join(newHome, "runtime", "versions"))
    return "it names a program folder outside runtime/versions";
  for (const change of marker.undo?.t3 ?? [])
    if (!isInside(oldHome, change.from) && !isInside(newHome, change.from))
      return "it names a T3 path outside the data folder";
  return null;
}

export function writeMarker(marker: Marker) {
  const home =
    lstatOrNull(marker.newHome)?.isDirectory() && !lstatOrNull(marker.oldHome) ? marker.newHome : marker.oldHome;
  replaceFileSync(markerIn(home), `${JSON.stringify(marker, null, 2)}\n`, 0o600);
}

export const stamp = (at: Date) => at.toISOString().slice(0, 10);

/** `~/kinbot-import-backup-<date>`, or the first free name after it. */
export function backupDirFor(osHome: string, at: Date): string {
  const base = path.join(osHome, `kinbot-import-backup-${stamp(at)}`);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    if (!lstatOrNull(candidate)) return candidate;
  }
}

export const systemctl = (exec: Exec, args: string[]) => exec("systemctl", ["--user", ...args]);
export const isActive = (exec: Exec, unit: string) =>
  systemctl(exec, ["is-active", "--quiet", unit]).then(
    () => true,
    () => false,
  );
export const isEnabled = (exec: Exec, unit: string) =>
  systemctl(exec, ["is-enabled", "--quiet", unit]).then(
    () => true,
    () => false,
  );

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const dirSize = async (dir: string, exec: Exec): Promise<number> => {
  try {
    const out = await exec("du", ["-sk", "--exclude=node_modules", "--exclude=versions", dir]);
    return Number(out.split(/\s/)[0]) * 1024 || 0;
  } catch {
    return 0;
  }
};

export const countBots = (botsRoot: string) => {
  try {
    return readdirSync(botsRoot).filter(
      (name) => !name.startsWith(".") && lstatOrNull(path.join(botsRoot, name, ".bot", "bot.json")),
    ).length;
  } catch {
    return 0;
  }
};

export const countRooms = (dbFile: string): number => {
  try {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      return (db.prepare("SELECT count(*) AS n FROM rooms").get() as { n: number }).n;
    } finally {
      db.close();
    }
  } catch {
    return 0;
  }
};

/** `THREEBOT_X=` at the start of a line of `.env` is a Kinbot setting under its old name: it becomes `KINBOT_X=`, unless that is set too. THREEBOT_HOME and THREEBOT_SERVICE are dropped. */
export function renameSettings(text: string): string {
  const has = new Set([...text.matchAll(/^\s*(KINBOT_[A-Z0-9_]+)\s*=/gm)].map((m) => m[1]));
  return text
    .split("\n")
    .flatMap((line) => {
      const m = /^(\s*)THREEBOT_([A-Z0-9_]+)(\s*=.*)$/.exec(line);
      if (!m) return [line];
      if (m[2] === "HOME" || m[2] === "SERVICE" || has.has(`KINBOT_${m[2]}`)) return [];
      return [`${m[1]}KINBOT_${m[2]}${m[3]}`];
    })
    .join("\n");
}

/** Runs `git worktree repair` in each bot's repository, so a worktree made before the move finds its repository again. */
export async function repairWorktrees(botsRoot: string, say: (line: string) => void) {
  let names: string[] = [];
  try {
    names = readdirSync(botsRoot);
  } catch {
    return;
  }
  for (const name of names) {
    const repo = path.join(botsRoot, name);
    const admin = path.join(repo, ".git", "worktrees");
    if (!lstatOrNull(path.join(repo, ".git"))?.isDirectory() || !lstatOrNull(admin)?.isDirectory()) continue;
    const trees: string[] = [];
    for (const id of readdirSync(admin)) {
      try {
        const where = readFileSync(path.join(admin, id, "gitdir"), "utf8").trim();
        const tree = path.dirname(where);
        if (existsSync(tree)) trees.push(tree);
      } catch {
        /* a worktree with no record */
      }
    }
    if (!trees.length) continue;
    try {
      // The repository is a bot's: git runs the way the gateway runs it there, with nothing in the repository able to start a program.
      await safeGit(repo, ["worktree", "repair", ...trees]);
    } catch (error) {
      say(
        `Couldn't repair the git worktrees of ${name} (${message(error)}). \`git -C ${repo} worktree repair\` does it by hand.`,
      );
    }
  }
}

export type ImportResult = { code: number; manual: T3Manual[] };

export type Plan = {
  oldHome: string;
  newHome: string;
  botsRoot: string;
  oldDb: string;
  bots: number;
  t3: { projects: number; threads: number; claude: number };
  oldUnit: string | null;
  dependents: Dependent[];
  oldRunning: boolean;
  unitDir: string;
  port: number;
  bun: { path: string; version: string };
  /** Bots are isolated: T3 holds the wrapper's path in its Claude instances. */
  isolated: boolean;
};

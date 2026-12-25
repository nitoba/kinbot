// Shared by the pieces of `kinbot import-threebot` (import-threebot.mts): what it is handed, what it records, and the small
// looks at the disk and at systemd that several steps make.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { plainRepository, safeGit, UnsafeRepository } from "./safe-git.mts";
import { CLI_NAME } from "../shared/brand.mts";
import {
  IMPORT_BACKUP_PREFIX,
  isInside,
  lstatOrNull,
  realOrSelf as realpathOrSelf,
  type OldPathHit,
} from "./import-home.mts";
import { backupCopyOf, type Dependent, type DependentRef, type UnitDirs } from "./import-service.mts";
import { type T3Change, type T3Manual, type T3Port } from "./import-t3.mts";
import { replaceFileSync } from "./safe-write.mts";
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

export const MARKER = "import-state.json";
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
  /** The timers that were running and were stopped with the units they trigger: started again at the end, or by an undo. */
  timersRunning?: string[];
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
  status: "running" | "rolling-back" | "done" | "rolled-back" | "rollback-failed";
  startedAt: string;
  finishedAt?: string;
  oldHome: string;
  newHome: string;
  backupDir: string;
  steps: string[];
  /** Undo steps that finished (a rollback that was cut or failed goes on from here, never repeating them). */
  undone?: string[];
  undo: Undo;
  expect: { bots: number; rooms: number };
  /** Your units that were edited: where they are. Their text is in the backup, and what is written is worked out from it. */
  dependents: DependentRef[];
  /** Files under tools/ that name the old folder: for the owner to change by hand (relative to the data folder). */
  tools: OldPathHit[];
  /** Units that are links to files outside the home and name the old folder or unit: not edited, listed. */
  linked?: { file: string; target: string }[];
  /** What the backup step put in the backup, so a run that resumes can check it is still there. */
  backup?: { tar: boolean; db: boolean; t3: string[]; unit: boolean };
  manual: T3Manual[];
  notes: string[];
};

/** The marker lives in the backup folder (0700, in the home folder), not in the data folder, which bots may write. */
export const markerIn = (backupDir: string) => path.join(backupDir, MARKER);

/** The marker of the import in progress (or done), found among the backup folders of `osHome`. A folder others could write is ignored. */
export function findMarker(osHome: string): Marker | null {
  let names: string[];
  try {
    names = readdirSync(osHome).filter((name) => name.startsWith(IMPORT_BACKUP_PREFIX));
  } catch {
    return null;
  }
  const found: Marker[] = [];
  for (const name of names) {
    const dir = path.join(osHome, name);
    const stats = lstatOrNull(dir);
    if (!stats?.isDirectory() || (stats.mode & 0o077) !== 0) continue;
    if (typeof process.getuid === "function" && stats.uid !== process.getuid()) continue;
    const marker = readJson(markerIn(dir));
    if (marker?.schema === 1) found.push({ ...(marker as Marker), backupDir: dir });
  }
  const newest = (list: Marker[]) =>
    list.toSorted((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))[0] ?? null;
  return (
    newest(
      found.filter((m) => m.status === "running" || m.status === "rolling-back" || m.status === "rollback-failed"),
    ) ?? newest(found.filter((m) => m.status === "done"))
  );
}

/**
 * Why a marker can't be believed, or null. It names paths a run acts on (files to write, a folder to remove), so each one is made
 * absolute (`..` and all) before it is checked, and must be where this command would have put it.
 */
export function markerProblem(
  marker: Marker,
  { osHome, unitDirs }: { osHome: string; unitDirs: UnitDirs },
): string | null {
  const home = path.resolve(osHome);
  const oldHome = path.join(home, ".threebot");
  const newHome = path.join(home, ".kinbot");
  if (path.resolve(marker.oldHome) !== oldHome || path.resolve(marker.newHome) !== newHome)
    return "it names other folders than ~/.threebot and ~/.kinbot";
  const backup = path.resolve(marker.backupDir);
  if (path.dirname(backup) !== home || !path.basename(backup).startsWith(IMPORT_BACKUP_PREFIX))
    return "its backup folder isn't a kinbot-import-backup-* folder in your home";
  for (const item of marker.dependents ?? [])
    if (!backupCopyOf(unitDirs, "", path.resolve(item.file)))
      return `it names a unit file outside ${unitDirs.config} and ${unitDirs.data}`;
  // A link into the renamed folder: the file it ends at, and what the link says, must be inside the home.
  const homes = [home, realpathOrSelf(home)];
  for (const item of marker.dependents ?? []) {
    if (!item.linkTo) continue;
    const link = path.resolve(path.dirname(item.file), item.linkTo);
    if (!item.target || ![item.target, link].every((where) => homes.some((h) => isInside(h, path.resolve(where)))))
      return "it names a linked unit outside your home";
  }
  const created = marker.undo?.runtime?.createdVersion;
  if (created && path.dirname(path.resolve(created)) !== path.join(newHome, "runtime", "versions"))
    return "it names a program folder outside runtime/versions";
  for (const change of marker.undo?.t3 ?? [])
    for (const where of [change.from, change.to])
      if (!isInside(oldHome, path.resolve(where)) && !isInside(newHome, path.resolve(where)))
        return "it names a T3 path outside the data folder";
  return null;
}

export function writeMarker(marker: Marker) {
  mkdirSync(marker.backupDir, { recursive: true, mode: 0o700 });
  replaceFileSync(markerIn(marker.backupDir), `${JSON.stringify(marker, null, 2)}\n`, 0o600);
}

export const stamp = (at: Date) => at.toISOString().slice(0, 10);

/** `~/kinbot-import-backup-<date>`, or the first free name after it. */
export function backupDirFor(osHome: string, at: Date): string {
  const base = path.join(osHome, `${IMPORT_BACKUP_PREFIX}${stamp(at)}`);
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
    // What the tar leaves out: `runtime/versions` (and only that one) and every node_modules.
    const out = await exec("du", [
      "-sk",
      "--exclude=node_modules",
      `--exclude=${path.join(dir, "runtime", "versions")}`,
      dir,
    ]);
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
      await plainRepository(repo);
      await safeGit(repo, ["worktree", "repair", ...trees]);
    } catch (error) {
      if (error instanceof UnsafeRepository) {
        say(`Left the git worktrees of ${name} as they were: ${error.message}. Look at that before you use git there.`);
        continue;
      }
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
  /** Files under tools/ that name the old folder, to be changed by hand. */
  tools: OldPathHit[];
  oldRunning: boolean;
  unitDir: string;
  unitDirs: UnitDirs;
  /** Units that are links to files outside the home and would change: for the owner to edit by hand. */
  linked: { file: string; target: string }[];
  port: number;
  bun: { path: string; version: string };
  /** Bots are isolated: T3 holds the wrapper's path in its Claude instances. */
  isolated: boolean;
};

/**
 * What is missing from the backup a run that resumes (or goes back) relies on, or null. The marker says what the backup step put there
 * (`marker.backup`); each of those has to be there, and the tar has to read back.
 */
export function backupProblem(marker: Marker, unitDirs: UnitDirs): string | null {
  const dir = marker.backupDir;
  const have = marker.backup;
  if (!have)
    return marker.steps.includes("backup") ? "the marker says the backup was made, but not what it holds" : null;
  const tar = path.join(dir, "threebot-home.tar");
  if (!lstatOrNull(tar)?.isFile() || (lstatOrNull(tar)?.size ?? 0) === 0) return `${tar} is missing or empty`;
  const listing = spawnSync("tar", ["-tf", tar], { stdio: ["ignore", "ignore", "ignore"], timeout: 120_000 });
  if (listing.status !== 0) return `${tar} doesn't read back`;
  if (have.db && !lstatOrNull(path.join(dir, OLD_DB))?.isFile()) return `${path.join(dir, OLD_DB)} is missing`;
  for (const name of have.t3)
    if (!lstatOrNull(path.join(dir, "t3", name))?.isFile()) return `${path.join(dir, "t3", name)} is missing`;
  if (have.unit && !lstatOrNull(path.join(dir, "systemd", "threebot.service"))?.isFile())
    return `${path.join(dir, "systemd", "threebot.service")} is missing`;
  for (const item of marker.dependents ?? []) {
    const copy = backupCopyOf(unitDirs, path.join(dir, "systemd", "dependents"), item.file);
    if (!copy || !lstatOrNull(copy)?.isFile()) return `${copy ?? item.file}: the copy of a unit is missing`;
  }
  return null;
}

/** The files under tools/ that name the old folder, for the owner to change by hand (they are never edited here). Empty when there are none. */
export function toolsWarning(tools: OldPathHit[] | undefined, home: string): string[] {
  if (!tools?.length) return [];
  return [
    `MANUAL STEP: ${tools.length} line(s) in files under ${path.join(home, "tools")} name .threebot. They are yours and are not changed: edit them to use .kinbot, or they will look in a folder that no longer exists:`,
    ...tools.map((hit) => `  ${path.join(home, "tools", hit.file)}:${hit.line}: ${hit.text}`),
  ];
}

/** The units that are links to files outside the home: they would change, and aren't edited. */
export function linkedWarning(linked: { file: string; target: string }[] | undefined): string[] {
  if (!linked?.length) return [];
  return [
    `MANUAL STEP: ${linked.length} unit(s) are links to files outside your home, so they are not edited; change \`threebot.service\` to \`kinbot.service\` and \`.threebot\` to \`.kinbot\` in them yourself:`,
    ...linked.map((item) => `  ${item.file} -> ${item.target}`),
  ];
}

/** What to do after an import that couldn't be undone completely: which file says what failed, what to check, and how to try again. */
export function rollbackFailedHelp(marker: Marker): string {
  if (marker.status === "rolling-back")
    return [
      `An earlier rollback was cut before it finished (the import is half put back). Your data is safe: ${marker.backupDir} has a tar of ${marker.oldHome}, the database and your units. Nothing was changed now.`,
      `Run \`${CLI_NAME} import-threebot --rollback\` to finish it: it only does what is still undone.`,
    ].join("\n");
  const record = path.join(marker.backupDir, MARKER);
  return [
    `An earlier import couldn't be undone completely. Your data is safe: ${marker.backupDir} has a tar of ${marker.oldHome}, the database and your units. Nothing was changed now.`,
    `1. Read ${path.join(marker.backupDir, "ROLLBACK-FAILED.txt")}: it says what couldn't be put back. README.txt in that folder says how to put each thing back by hand.`,
    `2. Run \`${CLI_NAME} import-threebot --rollback\`: it tries the undo again, and only does what is still undone.`,
    `3. If you put everything back by hand, check that ${marker.oldHome} is the real folder (with bots/), ${OLD_UNIT_NAME} is in ~/.config/systemd/user, and ${marker.newHome} is gone or empty. Then remove ${record} (and rename the backup folder) to run the import afresh.`,
  ].join("\n");
}

const OLD_UNIT_NAME = "threebot.service";

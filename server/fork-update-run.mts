// One update, as an explicit state machine that is saved at every step (runtime/update-run.json in THREEBOT_HOME: the folder
// an isolated bot can't write, because the updater acts on what it says outside the sandbox; see fork-update-paths.mts).
//
//   checking → downloading → backingUp → switching → verifying → done
//                  │                                    │
//   deferred ◄─────┘ (T3 out of range, T3 down)         └→ rollingBack → rolledBack (reason)
//
// Every active phase is written BEFORE its work starts, and every step of the work can be run again, so a process
// that dies anywhere is finished by the next one (`resumeUpdate` in fork-update-guard.mts) from what the file says:
// before the switch nothing changed, so it ends as deferred; after it, it verifies or rolls back.
// `at` is a heartbeat: the updater rewrites it while it works, so a reader can tell a live updater from a dead one.
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { uptime } from "node:os";
import path from "node:path";
import { parseBackupName } from "./fork-update-backup.mts";
import { replaceFileSync } from "./fork-safe-write.mts"; // fork: never through a link a bot put at a fixed name
import { backupsDir, isDirectChild, isVersion, isVersionDir, runFile } from "./fork-update-paths.mts";

/** `boot` is the boot of the machine `pid` ran on: a pid means nothing after a reboot, which can give it to another process. */
export type Base = { from: string; to: string; startedAt: string; at: string; pid: number; boot: string };

export type UpdateRun =
  | (Base & { phase: "checking" })
  | (Base & { phase: "downloading" })
  | (Base & { phase: "backingUp" })
  | (Base & { phase: "switching"; backup: string | null; previousDir: string | null; t3: string | null })
  | (Base & {
      phase: "verifying";
      backup: string | null;
      previousDir: string | null;
      t3: string | null;
      deadline: string;
    })
  | (Base & {
      phase: "rollingBack";
      backup: string | null;
      previousDir: string | null;
      t3: string | null;
      reason: string;
      restored: boolean;
    })
  | (Base & { phase: "done"; note?: string })
  | (Base & { phase: "rolledBack"; t3: string | null; reason: string; restored: boolean; answering: boolean })
  | (Base & { phase: "deferred"; reason: string; code: DeferCode; t3: string | null });

export type Phase = UpdateRun["phase"];
/** The run while it is in phase `P`. */
export type RunIn<P extends Phase> = Extract<UpdateRun, { phase: P }>;
export type DeferCode =
  "t3-incompatible" | "t3-down" | "download-failed" | "backup-failed" | "no-way-back" | "interrupted";
export const ACTIVE = ["checking", "downloading", "backingUp", "switching", "verifying", "rollingBack"] as const;
export const TERMINAL = ["done", "rolledBack", "deferred"] as const;
export type Active = (typeof ACTIVE)[number];
export type Terminal = (typeof TERMINAL)[number];
export type InFlight = Extract<UpdateRun, { phase: Active }>;
export type Finished = Extract<UpdateRun, { phase: Terminal }>;

export const isActive = (run: UpdateRun | null): run is InFlight =>
  Boolean(run) && (ACTIVE as readonly string[]).includes(run!.phase);
export const isFinished = (run: UpdateRun | null): run is Finished =>
  Boolean(run) && (TERMINAL as readonly string[]).includes(run!.phase);

/** The only moves there are. Anything else is a bug in the caller, and throws. */
const NEXT: Record<Phase, readonly Phase[]> = {
  checking: ["downloading", "deferred"],
  downloading: ["backingUp", "deferred"],
  backingUp: ["switching", "deferred"],
  switching: ["verifying", "done", "deferred"], // done: a copy with no service has nothing to verify; deferred: the switch never happened
  verifying: ["done", "rollingBack"],
  rollingBack: ["rolledBack"],
  done: [],
  rolledBack: [],
  deferred: [],
};
export const canMove = (from: Phase, to: Phase) => NEXT[from].includes(to);

/** The run a move produces, from the run before it. Throws on a move the table above doesn't have. */
export function advance<Next extends UpdateRun>(run: UpdateRun, next: Next): Next {
  if (run.phase !== next.phase && !canMove(run.phase, next.phase))
    throw new Error(`An update can't go from ${run.phase} to ${next.phase}.`);
  return next;
}

const DEFER_CODES: readonly string[] = [
  "t3-incompatible",
  "t3-down",
  "download-failed",
  "backup-failed",
  "no-way-back",
  "interrupted",
];
const MAX_RUN_BYTES = 64 * 1024;
const wrong = (what: string): never => {
  throw new Error(`${what} isn't valid`);
};

/**
 * Checks a parsed file as input from outside: the updater acts on it with Kinbot's own rights, so nothing in it is a path or a
 * name until it has been shown to be the one this install made. Throws a sentence naming what is wrong.
 */
function parseRun(raw: unknown, home: string): UpdateRun {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("it isn't an object");
  const o = raw as Record<string, unknown>;
  const text = (key: string): string => (typeof o[key] === "string" ? (o[key] as string) : wrong(key));
  const when = (key: string) => (Number.isNaN(Date.parse(text(key))) ? wrong(key) : text(key));
  const flag = (key: string): boolean => (typeof o[key] === "boolean" ? (o[key] as boolean) : wrong(key));
  const orNull = (key: string) => (o[key] === null ? null : text(key));
  const version = (key: string) => (isVersion(o[key]) ? (o[key] as string) : wrong(key));
  const pid = Number.isInteger(o.pid) && (o.pid as number) >= 0 ? (o.pid as number) : wrong("pid");
  const boot = text("boot");
  if (!boot || boot.length > 200) wrong("boot");
  const from = version("from");
  const base = { from, to: version("to"), startedAt: when("startedAt"), at: when("at"), pid, boot };
  // `previousDir` is where `current` is pointed to on a rollback: only the version the update started from will do.
  const previousDir = () => {
    const dir = orNull("previousDir");
    if (dir !== null && !isVersionDir(dir, from, home)) wrong("previousDir");
    return dir;
  };
  // `backup` becomes the database: only a file this install's backups would have, taken by the version the update started from.
  const backup = () => {
    const file = orNull("backup");
    if (file === null) return null;
    const dir = backupsDir(home);
    const made = parseBackupName(path.basename(file));
    if (!made || made.from !== from || !isDirectChild(file, dir)) wrong("backup");
    return file;
  };
  const code = () => (DEFER_CODES.includes(text("code")) ? (text("code") as DeferCode) : wrong("code"));
  switch (text("phase")) {
    case "checking":
    case "downloading":
    case "backingUp":
      return { ...base, phase: text("phase") as "checking" | "downloading" | "backingUp" };
    case "switching":
      return { ...base, phase: "switching", backup: backup(), previousDir: previousDir(), t3: orNull("t3") };
    case "verifying":
      return {
        ...base,
        phase: "verifying",
        backup: backup(),
        previousDir: previousDir(),
        t3: orNull("t3"),
        deadline: when("deadline"),
      };
    case "rollingBack":
      return {
        ...base,
        phase: "rollingBack",
        backup: backup(),
        previousDir: previousDir(),
        t3: orNull("t3"),
        reason: text("reason"),
        restored: flag("restored"),
      };
    case "done":
      return { ...base, phase: "done", ...(o.note === undefined ? {} : { note: text("note") }) };
    case "rolledBack":
      return {
        ...base,
        phase: "rolledBack",
        t3: orNull("t3"),
        reason: text("reason"),
        restored: flag("restored"),
        answering: flag("answering"),
      };
    case "deferred":
      return { ...base, phase: "deferred", reason: text("reason"), code: code(), t3: orNull("t3") };
    default:
      return wrong("phase");
  }
}

const said = new WeakMap<object, Set<string>>();

/**
 * The run in `home`, or null when there is none or what is there can't be trusted: a file that fails any check is ignored and
 * said (once per message and logger), never acted on.
 */
export function readRun(home: string, log: (line: string) => void = console.error): UpdateRun | null {
  const file = runFile(home);
  const ignore = (why: string) => {
    const seen = said.get(log) ?? said.set(log, new Set()).get(log)!;
    if (!seen.has(`${file} ${why}`)) {
      seen.add(`${file} ${why}`);
      log(`Ignoring the update run in ${file}: ${why}.`);
    }
    return null;
  };
  let text: string;
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) return ignore("it is a link");
    if (stat.size > MAX_RUN_BYTES) return ignore("it is too big");
    text = readFileSync(file, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? null
      : ignore(`it can't be read (${(error as Error).message})`);
  }
  try {
    return parseRun(JSON.parse(text), home);
  } catch (error) {
    return ignore(error instanceof Error ? error.message : String(error));
  }
}

export function writeRun(home: string, run: UpdateRun): void {
  mkdirSync(path.dirname(runFile(home)), { recursive: true });
  replaceFileSync(runFile(home), `${JSON.stringify(run, null, 2)}\n`);
}

/**
 * Which boot of this machine this is: Linux names it; elsewhere it is the time the machine started, which the clock
 * can move by a few seconds (`sameBoot` allows for that).
 */
export function bootId(): string {
  try {
    const id = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    if (id) return id;
  } catch {} // not Linux
  return `t:${Math.round(Date.now() / 1000 - uptime())}`;
}
export function sameBoot(a: string, b: string): boolean {
  if (a.startsWith("t:") && b.startsWith("t:")) return Math.abs(Number(a.slice(2)) - Number(b.slice(2))) <= 30;
  return a === b;
}

/** A run whose updater has not touched the file for this long, with no live process behind it, is dead. */
export const STALE_MS = 2 * 60 * 1000;

export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"; // someone else's, but there
  }
}

/**
 * When process `pid` started, as the system says it (Linux: its start tick in /proc; macOS and the BSDs: `ps -o lstart`), or null
 * when that can't be told. Two answers that differ for one pid are two processes: the first ended and its pid was given out again.
 */
export function processStart(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // The fields after the name (in parentheses, which may itself hold spaces): the start time is the 20th of them.
    const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    if (start) return `proc:${start}`;
  } catch {} // not Linux, or gone
  if (process.platform === "linux" || process.platform === "win32") return null;
  return psStart(pid);
}

/**
 * `ps -o lstart` for `pid`, the same whoever asks. ps writes that date in the caller's locale and time zone: the launchd gateway (no
 * LANG) and a `kinbot rollback` from Terminal (LANG=pt_BR.UTF-8, a local TZ) would read two dates for one process and take a live
 * holder's lock. So ps always runs in the C locale and UTC.
 */
export function psStart(pid: number, env: NodeJS.ProcessEnv = process.env): string | null {
  try {
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...env, LC_ALL: "C", LANG: "C", LC_TIME: "C", TZ: "UTC0" },
    }).trim();
    return out ? `ps-utc:${out}` : null;
  } catch {
    return null;
  }
}

/**
 * True when an active run's updater is gone: it let go of the run (`pid` 0, which an updater that fails does), or it ran in a boot
 * before this one (a reboot ended it, and its pid may now be another process), or it stopped writing and its pid doesn't answer.
 */
export function abandoned(
  run: UpdateRun | null,
  {
    now = Date.now,
    alive = processAlive,
    boot = bootId,
  }: { now?: () => number; alive?: (pid: number) => boolean; boot?: () => string } = {},
): run is InFlight {
  if (!isActive(run)) return false;
  if (run.pid === 0 || !sameBoot(run.boot, boot())) return true;
  return now() - Date.parse(run.at) >= STALE_MS && !alive(run.pid);
}

/** What the app and the next start read of a finished run: one sentence and the versions. */
export type RunSummary = {
  phase: Phase;
  from: string;
  to: string;
  at: string;
  reason: string | null;
  restored: boolean | null;
  /** Why a held-back update was held back (and so whether it is tried again by itself); null for any other phase. */
  code: DeferCode | null;
};
export function summarize(run: UpdateRun | null): RunSummary | null {
  if (!run) return null;
  return {
    phase: run.phase,
    from: run.from,
    to: run.to,
    at: run.at,
    reason: "reason" in run ? run.reason : null,
    restored: "restored" in run ? run.restored : null,
    code: "code" in run ? run.code : null,
  };
}

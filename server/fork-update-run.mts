// One update, as an explicit state machine that is saved at every step (update-run.json in THREEBOT_HOME).
//
//   checking → downloading → backingUp → switching → verifying → done
//                  │                                    │
//   deferred ◄─────┘ (T3 out of range, T3 down)         └→ rollingBack → rolledBack (reason)
//
// Every active phase is written BEFORE its work starts, and every step of the work can be run again, so a process
// that dies anywhere is finished by the next one (`resumeUpdate` in fork-update-guard.mts) from what the file says:
// before the switch nothing changed, so it ends as deferred; after it, it verifies or rolls back.
// `at` is a heartbeat: the updater rewrites it while it works, so a reader can tell a live updater from a dead one.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { replaceFileSync } from "./fork-safe-write.mts"; // fork: never through a link a bot put at a fixed name

export type Base = { from: string; to: string; startedAt: string; at: string; pid: number };

export type UpdateRun =
  | (Base & { phase: "checking" })
  | (Base & { phase: "downloading" })
  | (Base & { phase: "backingUp" })
  | (Base & { phase: "switching"; backup: string | null; previousDir: string | null })
  | (Base & { phase: "verifying"; backup: string | null; previousDir: string | null; deadline: string })
  | (Base & {
      phase: "rollingBack";
      backup: string | null;
      previousDir: string | null;
      reason: string;
      restored: boolean;
    })
  | (Base & { phase: "done"; note?: string })
  | (Base & { phase: "rolledBack"; reason: string; restored: boolean; answering: boolean })
  | (Base & { phase: "deferred"; reason: string; code: DeferCode; t3: string | null });

export type Phase = UpdateRun["phase"];
/** The run while it is in phase `P`. */
export type RunIn<P extends Phase> = Extract<UpdateRun, { phase: P }>;
export type DeferCode = "t3-incompatible" | "t3-down" | "download-failed" | "backup-failed" | "interrupted";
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

export const runFile = (home: string) => path.join(home, "update-run.json");

export function readRun(home: string): UpdateRun | null {
  try {
    const run = JSON.parse(readFileSync(runFile(home), "utf8")) as Partial<UpdateRun>;
    const known =
      (ACTIVE as readonly string[]).includes(String(run.phase)) ||
      (TERMINAL as readonly string[]).includes(String(run.phase));
    return known && typeof run.from === "string" && typeof run.to === "string" ? (run as UpdateRun) : null;
  } catch {
    return null;
  }
}

export function writeRun(home: string, run: UpdateRun): void {
  mkdirSync(home, { recursive: true });
  replaceFileSync(runFile(home), `${JSON.stringify(run, null, 2)}\n`);
}

/** The file is only there once an update has run. */
export const hasRun = (home: string) => existsSync(runFile(home));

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

/** True when an active run's updater is gone: it stopped writing, and its pid doesn't answer. */
export function abandoned(
  run: UpdateRun | null,
  { now = Date.now, alive = processAlive }: { now?: () => number; alive?: (pid: number) => boolean } = {},
): run is InFlight {
  if (!isActive(run)) return false;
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
  };
}

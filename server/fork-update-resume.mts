// Who finishes an update whose updater died (killed, or ended by a reboot). Two callers look, so neither has to be alive for the
// other: the gateway, every minute while it runs, and the CLI's `serve` before it starts the gateway at all, which is the one
// that still runs when the new version crash-loops and its gateway never gets to look. Both call this; the lock
// (fork-update-lock.mts) lets only one updater finish a run, so looking twice is harmless.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { versionsDir } from "./fork-update-paths.mts";
import { abandoned, readRun } from "./fork-update-run.mts";

export type ResumeUpdater = (version: string, options: { resume: true; cli?: string }) => ChildProcess;

/**
 * Starts the updater that finishes the update that is stuck, or does nothing when none is. It is the CLI of the version the
 * update started from when that is still installed (and isn't this one): the version that worked is the one to trust to put
 * things right.
 */
export function startResume({
  home,
  version,
  start,
  log,
  check,
}: {
  home: string;
  /** The version running this code. */
  version: string;
  start: ResumeUpdater;
  log: (line: string) => void;
  check?: Parameters<typeof abandoned>[1];
}): ChildProcess | null {
  const run = readRun(home, log);
  if (!abandoned(run, check)) return null;
  const older = path.join(versionsDir(home), run.from, "server", "cli.mjs");
  log(`The updater to ${run.to} stopped in ${run.phase}; starting another to finish it`);
  return start(run.to, { resume: true, ...(version !== run.from && existsSync(older) ? { cli: older } : {}) });
}

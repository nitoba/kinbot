// The parts of a guarded update that touch Kinbot's own files, wired to the real ones: the release folders and their
// links (release.mts), the database copy, the T3 range in the unpacked release. What the update has to ask of the
// outside (the service manager and the gateway's answer) comes from the caller, so a test can run all of this
// against a temp THREEBOT_HOME with a stub in their place.
import path from "node:path";
import { backupDatabase, restoreDatabase } from "./fork-update-backup.mts";
import type { GuardDeps } from "./fork-update-guard.mts";
import { readT3Range } from "./fork-t3-compat.mts";
import { activate, installRelease, prune, readLink, returnTo, runtimePaths, type FetchBytes } from "./release.mts";

export type Outside = Pick<
  GuardDeps,
  | "managed"
  | "baseline"
  | "probe"
  | "stop"
  | "start"
  | "restart"
  | "now"
  | "sleep"
  | "pid"
  | "verifyMs"
  | "backMs"
  | "pollMs"
>;

export function guardDeps({
  home,
  from,
  dbFile,
  log,
  outside,
  fetchImpl,
  bun,
}: {
  home: string;
  from: string;
  /** The gateway's database: THREEBOT_HOME/bots/.botapp/threebot.db unless BOTS_ROOT says otherwise. */
  dbFile: string;
  log: (line: string) => void;
  outside: Outside;
  fetchImpl?: FetchBytes;
  bun?: string;
}): GuardDeps {
  const paths = runtimePaths(home);
  return {
    home,
    from,
    log,
    ...outside,
    install: (release) =>
      installRelease(release, { home, log, ...(fetchImpl ? { fetchImpl } : {}), ...(bun ? { bun } : {}) }),
    readRange: readT3Range,
    backup: () => backupDatabase({ home, dbFile, from, ...(outside.now ? { now: outside.now } : {}) }),
    restore: (backup) => void restoreDatabase({ backup, dbFile, ...(outside.now ? { now: outside.now } : {}) }),
    currentDir: () => readLink(paths.current),
    versionDir: (version) => path.join(paths.versions, version),
    activate: (dir) => activate(dir, home),
    returnTo: (dir) => returnTo(dir, home),
    prune: () => prune(home),
  };
}

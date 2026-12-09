// One updater at a time. `runtime/update.lock` is made with O_EXCL (only one process can create it) and says who made it: the
// pid, when that process started, and the boot it ran in. A holder that is dead, from before the last reboot, or whose pid now
// belongs to a process that started at another time (the pid was given out again) no longer holds it; a live one always does.
// The updater that can't get it stops and says why.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { lockFile, runtimeDir } from "./fork-update-paths.mts";
import { bootId, processAlive, processStart, sameBoot } from "./fork-update-run.mts";

/** Another updater has the lock. `message` says who, in a sentence for the person who ran the update. */
export class UpdateBusy extends Error {
  override name = "UpdateBusy";
}

type Holder = { pid: number; boot: string; start?: string | null };
/** How long a lock nobody has written to yet is believed to be a holder still writing it. */
const WRITING_MS = 10_000;

export type Lock = { release(): void };

/** Who holds the lock file: null when it is old or unreadable (nobody), "writing" when it is new and still empty. */
function holderOf(file: string, now: number): Holder | "writing" | null {
  try {
    const held = JSON.parse(readFileSync(file, "utf8")) as Partial<Holder>;
    if (Number.isInteger(held.pid) && typeof held.boot === "string")
      return { pid: held.pid!, boot: held.boot, start: typeof held.start === "string" ? held.start : null };
  } catch {} // empty or cut off: see below
  try {
    return now - statSync(file).mtimeMs < WRITING_MS ? "writing" : null;
  } catch {
    return null; // gone since
  }
}

/** How a start time was read (`proc:`, `ps-utc:`): two read different ways can't be compared. */
const kind = (start: string) => start.slice(0, start.indexOf(":") + 1);
/** True unless the holder's pid now belongs to a process that started at another time than the one that took the lock. */
function sameProcess(held: Holder, startOf: (pid: number) => string | null): boolean {
  if (!held.start) return true; // a lock from before the start was written down, or a system that can't tell
  const now = startOf(held.pid);
  // Read another way (a holder from an older version): can't tell, so the live pid is believed.
  return now === null || kind(now) !== kind(held.start) || now === held.start;
}

/** Takes the lock, or throws UpdateBusy. Whoever takes it lets go with `release()`. */
export function acquireUpdateLock(
  home: string,
  {
    pid = process.pid,
    boot = bootId(),
    alive = processAlive,
    now = Date.now,
    startOf = processStart,
  }: {
    pid?: number;
    boot?: string;
    alive?: (pid: number) => boolean;
    now?: () => number;
    /** When a process started; null when that can't be told (then a live pid is believed). */
    startOf?: (pid: number) => string | null;
  } = {},
): Lock {
  const file = lockFile(home);
  mkdirSync(runtimeDir(home), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try {
      const fd = openSync(file, "wx", 0o600);
      try {
        writeSync(fd, `${JSON.stringify({ pid, boot, start: startOf(pid), at: new Date(now()).toISOString() })}\n`);
      } catch (error) {
        rmSync(file, { force: true });
        throw error;
      } finally {
        closeSync(fd);
      }
      return {
        release() {
          const held = holderOf(file, now());
          if (held && held !== "writing" && held.pid === pid && held.boot === boot) rmSync(file, { force: true });
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const held = holderOf(file, now());
      const live =
        held === "writing" ||
        (held !== null && sameBoot(held.boot, boot) && alive(held.pid) && sameProcess(held, startOf));
      if (live || attempt > 0)
        throw new UpdateBusy(
          held && held !== "writing"
            ? `Another update is running (process ${held.pid}). Wait for it to finish.`
            : "Another update is starting. Wait for it to finish.",
        );
      rmSync(file, { force: true }); // a holder that is gone: take over, once
    }
  }
}

// (#299) "Keep the computer awake near routines": with it on, this computer doesn't go to sleep in the 10 minutes before a
// routine's run, and only then. Linux asks logind (`systemd-inhibit --what=sleep`, the screen may still turn off); macOS asks
// `caffeinate -i`. The hold is a child process that ends by itself a little after the run's time, so a gateway that dies
// leaves nothing held for long. The choice is this computer's, kept in a small file beside the gateway's other data.
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { existsSync, promises as fs, readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import path from "node:path";
import { replaceFile } from "./safe-write.mts";

/** How long before a run the computer is kept awake. */
export const AWAKE_BEFORE_MS = 10 * 60_000;
/** How long after the run's time the hold lasts: T3 runs a due run within seconds, a late one within its grace. */
const AWAKE_AFTER_MS = 3 * 60_000;
/** A hold that ends this soon after it started was refused. */
const REFUSED_WITHIN_MS = 3000;

export type KeepAwakeStatus = {
  on: boolean;
  /** Whether this computer can be kept awake at all (Linux with systemd, macOS). */
  supported: boolean;
  /** Held now, until then. */
  until: string | null;
  /** Why the last hold didn't take, in the system's words. */
  error: string | null;
};

type Task = {
  enabled?: boolean;
  blockedByPolicy?: string | null;
  schedule?: { type?: string } | null;
  nextRunAt?: string | null;
};
type Spawn = (command: string, args: string[]) => ChildProcess;

/** Whether a file is there; a runtime that may not look (Node's permission model) says no, and nothing is held. */
const exists = (file: string) => {
  try {
    return existsSync(file);
  } catch {
    return false;
  }
};

/** The command that holds sleep off for `seconds`, or null where there is none. */
export function holdCommand(
  platform: NodeJS.Platform,
  seconds: number,
  why: string,
  found: (file: string) => boolean = exists,
): { command: string; args: string[] } | null {
  const secs = String(Math.max(1, Math.ceil(seconds)));
  if (platform === "darwin") return { command: "/usr/bin/caffeinate", args: ["-i", "-t", secs] };
  if (platform !== "linux") return null;
  const inhibit = ["/usr/bin/systemd-inhibit", "/bin/systemd-inhibit"].find(found);
  const sleep = ["/usr/bin/sleep", "/bin/sleep"].find(found);
  if (!inhibit || !sleep) return null;
  return {
    command: inhibit,
    args: ["--what=sleep", "--who=Kinbot", `--why=${why}`, "--mode=block", sleep, secs],
  };
}

/** The next run that wants the computer awake: an enabled, timed routine's, not yet past. */
export function nextWake(tasks: readonly Task[], now: number): number | null {
  let soonest: number | null = null;
  for (const task of tasks) {
    if (task.enabled !== true || task.blockedByPolicy || task.schedule?.type === "webhook") continue;
    const at = Date.parse(task.nextRunAt ?? "");
    if (!Number.isFinite(at) || at < now - 60_000) continue;
    if (soonest === null || at < soonest) soonest = at;
  }
  return soonest;
}

export function createKeepAwake({
  file,
  platform = process.platform,
  spawn = (command, args) => nodeSpawn(command, args, { stdio: ["ignore", "ignore", "pipe"] }),
  now = () => Date.now(),
  why = () => "A routine runs soon",
  tickMs = 30_000,
  found: look = exists,
  dry = false,
  log = () => {},
}: {
  file: string;
  platform?: NodeJS.Platform;
  spawn?: Spawn;
  now?: () => number;
  /** The reason the system shows for the hold, in the owner's language. */
  why?: () => string;
  tickMs?: number;
  found?: (file: string) => boolean;
  /** The fixture's: the computer can be kept awake, and a hold is a process that does nothing. */
  dry?: boolean;
  log?: (line: string) => void;
}) {
  const found = dry ? () => true : look;
  if (dry) spawn = () => Object.assign(new EventEmitter(), { kill: () => true }) as unknown as ChildProcess;
  let on = false;
  try {
    on = JSON.parse(readFileSync(file, "utf8"))?.on === true;
  } catch {
    /* Off until the person turns it on. */
  }
  let tasks: readonly Task[] = [];
  /** The end of a hold the system refused: not asked again for the same run. */
  let refusedFor = 0;
  let child: ChildProcess | null = null;
  let until = 0;
  let error: string | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const release = () => {
    if (child) {
      child.removeAllListeners("exit");
      child.kill("SIGTERM");
    }
    child = null;
    until = 0;
  };
  const hold = (end: number) => {
    const command = holdCommand(platform, (end - now()) / 1000, why(), found);
    if (!command) return;
    release();
    const started = now();
    let said = "";
    let proc: ChildProcess;
    try {
      proc = spawn(command.command, command.args);
    } catch (cause) {
      error = (cause as Error).message;
      return;
    }
    proc.stderr?.setEncoding("utf8").on("data", (chunk: string) => (said = (said + chunk).slice(-400)));
    proc.on("error", (cause) => {
      if (child === proc) release();
      error = cause.message;
    });
    proc.on("exit", (code) => {
      if (child !== proc) return;
      child = null;
      until = 0;
      if (code !== 0 && now() - started < REFUSED_WITHIN_MS) {
        error = said.trim().split("\n").at(-1) || `exit ${code}`;
        refusedFor = end;
        log(`keep awake: refused (${error})`);
      }
    });
    child = proc;
    until = end;
    error = null;
    log(`keep awake: held until ${new Date(end).toISOString()}`);
  };
  const tick = () => {
    if (!on) return release();
    const at = now();
    const wake = nextWake(tasks, at);
    if (wake === null || wake - at > AWAKE_BEFORE_MS) {
      if (child && at > until) release();
      return;
    }
    const end = wake + AWAKE_AFTER_MS;
    // Held already for this run (or a later one): nothing to do. A refused hold is not tried again every tick.
    if (child && until >= end) return;
    if (!child && error && refusedFor === end) return;
    hold(end);
    if (!child) refusedFor = end;
  };

  return {
    supported: () => holdCommand(platform, 1, "", found) !== null,
    status(): KeepAwakeStatus {
      return {
        on,
        supported: holdCommand(platform, 1, "", found) !== null,
        until: child && until > 0 ? new Date(until).toISOString() : null,
        error,
      };
    },
    async set(next: boolean) {
      on = next;
      error = null;
      await fs.mkdir(path.dirname(file), { recursive: true });
      await replaceFile(file, `${JSON.stringify({ on })}\n`, 0o600);
      tick();
      return this.status();
    },
    noticeTasks(next: readonly Task[]) {
      tasks = next;
      tick();
    },
    start() {
      if (timer) return;
      timer = setInterval(tick, tickMs);
      timer.unref?.();
      tick();
    },
    tick,
    close() {
      if (timer) clearInterval(timer);
      timer = null;
      release();
    },
  };
}

export type KeepAwake = ReturnType<typeof createKeepAwake>;

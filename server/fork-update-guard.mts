// A guarded update (docs/self-hosting.md, "Updates that undo themselves"): the whole life of one update as the state
// machine in fork-update-run.mts. It runs in the updater, which is the OLD version's code on purpose: the version that
// works is the one that watches the new one, and puts itself back when the new one doesn't.
//
// One updater runs at a time (fork-update-lock.mts), the way back is always the version the updater came from, and an updater
// that fails after the switch lets go of its run so the next one finishes it at once.
//
// The world (network, files, service manager, the gateway's answer) comes in through `GuardDeps`, so a test can run
// the real steps against a temp THREEBOT_HOME with a stub for the service and the gateway.
import type { Release } from "./release.mts";
import { checkT3, type T3Range } from "./fork-t3-compat.mts";
import type { Readiness } from "./fork-readiness.mts";
import { acquireUpdateLock, UpdateBusy, type Lock } from "./fork-update-lock.mts";
import { isVersion, isVersionDir, versionsDir } from "./fork-update-paths.mts";
import {
  abandoned,
  advance,
  bootId,
  isActive,
  readRun,
  sameBoot,
  writeRun,
  type DeferCode,
  type Finished,
  type RunIn,
  type UpdateRun,
} from "./fork-update-run.mts";

/** How long the new version has to answer, and how long the old one gets when it has to come back. */
export const VERIFY_MS = 90_000;
export const BACK_MS = 60_000;
/** An updater taking over from a dead one gives the new version at least this long, whatever was left of its deadline. */
export const MIN_GRACE_MS = 30_000;
/** After a reboot, the machine, T3 Code and the gateway all start at once: a good version that waits for T3 Code gets this long, not 30 s. */
export const REBOOT_GRACE_MS = 5 * 60_000;

/** One look at whichever gateway answers on the port now. `ready` is null for a version too old to check itself. */
export type Probe = { version: string; ready: boolean | null; problems: string[]; t3: Readiness["t3"] | null };

export type GuardDeps = {
  home: string;
  /** The version that runs now. */
  from: string;
  /** False for a copy with no background service: it switches the link and has nothing to restart or verify. */
  managed: boolean;
  log: (line: string) => void;
  /** The running gateway before anything changes: null when it doesn't answer. */
  baseline: () => Promise<Probe | null>;
  probe: () => Promise<Probe | null>;
  install: (release: Pick<Release, "version" | "archive" | "sums">) => Promise<string>;
  readRange: (dir: string) => T3Range | null;
  /** Copies the database; null when there isn't one yet. */
  backup: () => string | null;
  /** Puts a backup back as the database, with the gateway stopped. */
  restore: (backup: string) => void;
  /** Where `current` points. */
  currentDir: () => Promise<string | null>;
  versionDir: (version: string) => string;
  activate: (dir: string) => Promise<unknown>;
  /** Points `current` at `dir` again and forgets the `previous` link that led to the version it leaves. */
  returnTo: (dir: string) => Promise<unknown>;
  stop: () => Promise<unknown>;
  start: () => Promise<unknown>;
  restart: () => Promise<unknown>;
  prune: () => Promise<string[]>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  pid?: number;
  /** Which boot of the machine this runs in (default: this one's); written with the pid. */
  boot?: string;
  /** Whether a process answers: how the lock and a run tell a dead updater from a live one. */
  alive?: (pid: number) => boolean;
  verifyMs?: number;
  backMs?: number;
  pollMs?: number;
  /** MIN_GRACE_MS and REBOOT_GRACE_MS, for a test. */
  graceMs?: number;
  rebootGraceMs?: number;
};

const sameDir = (a: string | null, b: string) => Boolean(a) && a!.replace(/\/+$/, "") === b.replace(/\/+$/, "");
const seconds = (ms: number) => Math.round(ms / 1000);

/** What one update run does with its deps: each move is written down before its work starts. */
function machine(d: GuardDeps, first: UpdateRun) {
  const now = d.now ?? (() => new Date());
  const pid = d.pid ?? process.pid;
  const boot = d.boot ?? bootId();
  let run = first;
  const save = (next: UpdateRun) => {
    run = next;
    writeRun(d.home, run);
    return run;
  };
  return {
    get run() {
      return run;
    },
    /** Move to `next`, stamped with the time, this process and this boot. Throws on a move the machine doesn't have. */
    move<Next extends UpdateRun>(next: Omit<Next, "at" | "pid" | "boot">): Next {
      return save(advance(run, { ...next, at: now().toISOString(), pid, boot } as Next)) as Next;
    },
    /** The heartbeat: the same phase, written again, so a reader can see the updater is alive. */
    beat() {
      save({ ...run, at: now().toISOString(), pid, boot });
    },
    /**
     * An updater that fails lets go of its run: pid 0 is nobody, so the next one to look (the gateway, the CLI at start-up,
     * `update --resume`) finishes it at once, from the phase it was written in, instead of waiting for it to go stale.
     */
    letGo() {
      if (!isActive(run)) return;
      try {
        writeRun(d.home, { ...run, pid: 0 });
      } catch {} // the failure that got us here may be this one: what is on disk is what the next updater reads
    },
  };
}

export type Verdict = { ok: true } | { ok: false; why: string };

/** Polls until `version` answers, ready, or the time is up; says why not in the second case. */
async function waitFor(d: GuardDeps, version: string, ms: number, beat: () => void): Promise<Verdict> {
  const now = d.now ?? (() => new Date());
  const sleep = d.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t)));
  const poll = d.pollMs ?? 1000;
  const end = now().getTime() + ms;
  let last: Probe | null = null;
  let beatAt = now().getTime();
  for (;;) {
    last = await d.probe().catch(() => null);
    if (last && last.version === version && last.ready !== false) return { ok: true };
    if (now().getTime() >= end) break;
    if (now().getTime() - beatAt >= 10_000) {
      beat();
      beatAt = now().getTime();
    }
    await sleep(poll);
  }
  const wait = `within ${seconds(ms)} seconds`;
  if (!last) return { ok: false, why: `didn't answer ${wait}` };
  if (last.version !== version)
    return { ok: false, why: `never took over: ${last.version} was still the one answering ${wait}` };
  return { ok: false, why: `started, but ${last.problems.join(" and ") || "wasn't ready"}` };
}

/** The lock for this updater; throws UpdateBusy when another has it. */
const lockFor = (d: GuardDeps, alive = d.alive): Lock =>
  acquireUpdateLock(d.home, {
    ...(d.pid === undefined ? {} : { pid: d.pid }),
    boot: d.boot ?? bootId(),
    ...(alive ? { alive } : {}),
  });

/**
 * A new update, start to finish. Refuses (UpdateBusy) while another updater runs, or while an earlier update is waiting to be
 * finished: the way back of a run that is still going must not be moved by a new one.
 */
export async function updateTo(
  d: GuardDeps,
  release: Pick<Release, "version" | "archive" | "sums">,
): Promise<Finished> {
  const to = release.version;
  if (!isVersion(d.from) || !isVersion(to)) throw new Error(`Not a version: ${isVersion(d.from) ? to : d.from}`);
  if (d.from === to) throw new Error(`Kinbot is already on ${to}.`);
  const lock = lockFor(d);
  try {
    const found = readRun(d.home, d.log);
    if (isActive(found)) {
      const earlier = found.to;
      const check = { alive: d.alive, ...(d.boot ? { boot: () => d.boot! } : {}) };
      throw new UpdateBusy(
        abandoned(found, check)
          ? `An earlier update to ${earlier} didn't finish. Kinbot finishes it by itself within a minute; update again after that.`
          : `An update to ${earlier} is already running.`,
      );
    }
    return await runUpdate(d, release);
  } finally {
    lock.release();
  }
}

async function runUpdate(d: GuardDeps, release: Pick<Release, "version" | "archive" | "sums">): Promise<Finished> {
  const now = d.now ?? (() => new Date());
  const stamp = now().toISOString();
  const to = release.version;
  const first: UpdateRun = {
    phase: "checking",
    from: d.from,
    to,
    startedAt: stamp,
    at: stamp,
    pid: d.pid ?? process.pid,
    boot: d.boot ?? bootId(),
  };
  const m = machine(d, first);
  try {
    writeRun(d.home, first);
    return await steps(d, m, release, { from: d.from, to, startedAt: stamp });
  } catch (error) {
    m.letGo();
    throw error;
  }
}

type Link = { from: string; to: string; startedAt: string };

async function steps(
  d: GuardDeps,
  m: Machine,
  release: Pick<Release, "version" | "archive" | "sums">,
  link: Link,
): Promise<Finished> {
  const to = link.to;
  const defer = (code: DeferCode, reason: string, t3: string | null = null): Finished => {
    return m.move<RunIn<"deferred">>({ ...link, phase: "deferred", code, reason, t3 });
  };

  // checking: the gateway that runs now must be well, or a failed check later couldn't be blamed on the update.
  const before = await d.baseline().catch(() => null);
  const t3 = before?.t3?.version ?? null;
  if (before?.t3 && !before.t3.connected) {
    return defer("t3-down", `T3 Code isn't answering, so ${to} waits until it does.`, t3);
  }

  m.move<RunIn<"downloading">>({ ...link, phase: "downloading" });
  let dir: string;
  try {
    dir = await d.install(release);
  } catch (error) {
    return defer("download-failed", error instanceof Error ? error.message : String(error), t3);
  }
  const range = checkT3(d.readRange(dir), t3, to);
  if (!range.ok) return defer("t3-incompatible", range.reason, t3);

  // The way back is the version this updater came from, whatever `current` points at by now: another updater may have moved it.
  // With a service to restart and no such version kept, an update that fails couldn't be undone: it ends here, before the backup.
  const wanted = d.versionDir(d.from);
  const previousDir = isVersionDir(wanted, d.from, d.home) ? wanted : null;
  if (previousDir && sameDir(previousDir, dir)) throw new Error(`The way back from ${to} would be ${to} itself.`);
  if (!previousDir && d.managed)
    return defer(
      "no-way-back",
      `there is no way back from ${to}: v${d.from} isn't kept in ${versionsDir(d.home)}, so an update that failed couldn't be undone`,
      t3,
    );

  m.move<RunIn<"backingUp">>({ ...link, phase: "backingUp" });
  let backup: string | null;
  try {
    backup = d.backup();
    d.log(backup ? `Backed up the database to ${backup}` : "No database to back up yet");
  } catch (error) {
    return defer(
      "backup-failed",
      `the database couldn't be backed up (${error instanceof Error ? error.message : String(error)})`,
      t3,
    );
  }

  m.move<RunIn<"switching">>({ ...link, phase: "switching", backup, previousDir, t3 });
  await d.activate(dir);
  d.log(`Switched to ${to}`);
  if (!d.managed)
    return m.move<RunIn<"done">>({ ...link, phase: "done", note: `Installed ${to}. Restart Kinbot to use it.` });
  const restart = await restartOnto(d, to);
  return verifyOrRollBack(d, m, d.verifyMs ?? VERIFY_MS, restart);
}

/** Restarts the service onto the new version. A restart that fails isn't the end of it: whether the new version answers decides. */
async function restartOnto(d: GuardDeps, to: string): Promise<string | null> {
  try {
    await d.restart();
    d.log(`Restarted on ${to}; waiting for it to answer`);
    return null;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    d.log(`ERROR: couldn't restart onto ${to}: ${why}`);
    return why;
  }
}

type Machine = ReturnType<typeof machine>;

/** From `switching` on: the new version has to prove itself, or the old one comes back. */
async function verifyOrRollBack(
  d: GuardDeps,
  m: Machine,
  ms: number,
  restartFailed: string | null = null,
): Promise<Finished> {
  const now = d.now ?? (() => new Date());
  const cur = m.run as RunIn<"switching" | "verifying">;
  const link = { from: cur.from, to: cur.to, startedAt: cur.startedAt };
  const verifying =
    cur.phase === "verifying"
      ? cur
      : m.move<RunIn<"verifying">>({
          ...link,
          phase: "verifying",
          backup: cur.backup,
          previousDir: cur.previousDir,
          t3: cur.t3,
          deadline: new Date(now().getTime() + ms).toISOString(),
        });
  const verdict = await waitFor(d, cur.to, ms, () => m.beat());
  if (verdict.ok) {
    const removed = await d.prune().catch(() => []);
    d.log(`Kinbot ${cur.to} is running.${removed.length ? ` Removed ${removed.join(", ")}.` : ""}`);
    return m.move<RunIn<"done">>({ ...link, phase: "done" });
  }
  const reason = restartFailed
    ? `v${cur.to} couldn't be started (${restartFailed}), and ${verdict.why}`
    : `v${cur.to} ${verdict.why}`;
  d.log(`${cur.to} failed its check (${verdict.why}); rolling back`);
  return rollBack(d, m, reason, verifying.backup, verifying.previousDir, verifying.t3, false);
}

async function rollBack(
  d: GuardDeps,
  m: Machine,
  reason: string,
  backup: string | null,
  previousDir: string | null,
  t3: string | null,
  restoredAlready: boolean,
): Promise<Finished> {
  const link = { from: m.run.from, to: m.run.to, startedAt: m.run.startedAt };
  let restored = restoredAlready;
  if (m.run.phase !== "rollingBack")
    m.move<RunIn<"rollingBack">>({ ...link, phase: "rollingBack", backup, previousDir, t3, reason, restored });
  if (previousDir) await d.returnTo(previousDir);
  else d.log("ERROR: there is no earlier version to go back to");
  if (backup && !restored && d.managed) {
    try {
      await d.stop();
      d.restore(backup);
      restored = true;
      d.log("Put the database back as it was before the update");
      m.move<RunIn<"rollingBack">>({ ...link, phase: "rollingBack", backup, previousDir, t3, reason, restored });
    } catch (error) {
      d.log(`ERROR: couldn't put the database back: ${error instanceof Error ? error.message : String(error)}`);
    }
    await d.start();
  } else await d.restart();
  const back = await waitFor(d, m.run.from, d.backMs ?? BACK_MS, () => m.beat());
  if (!back.ok) d.log(`ERROR: ${m.run.from} isn't answering either: ${back.why}`);
  return m.move<RunIn<"rolledBack">>({ ...link, phase: "rolledBack", t3, reason, restored, answering: back.ok });
}

/**
 * Finishes an update whose updater died. Only acts on a run that is active and abandoned (`abandoned`: its updater let go
 * of it, or ran before the last reboot, or stopped writing with no process behind it), and only for the one updater that
 * gets the lock. Before the switch nothing changed, so that run ends as deferred; after it the new version is verified for
 * what is left of its time, or the old one comes back. Returns null when there is nothing to finish or another updater is on it.
 */
export async function resumeUpdate(
  d: GuardDeps,
  check: { now?: () => number; alive?: (pid: number) => boolean } = {},
): Promise<Finished | null> {
  const alive = check.alive ?? d.alive;
  const dead = (candidate: UpdateRun | null) =>
    abandoned(candidate, {
      now: check.now ?? (() => (d.now ?? (() => new Date()))().getTime()),
      ...(alive ? { alive } : {}),
      ...(d.boot ? { boot: () => d.boot! } : {}),
    });
  if (!dead(readRun(d.home, d.log))) return null;
  let lock: Lock;
  try {
    lock = lockFor(d, alive);
  } catch (error) {
    if (!(error instanceof UpdateBusy)) throw error;
    d.log(error.message);
    return null;
  }
  try {
    const found = readRun(d.home, d.log); // again, now that nobody else can be finishing it
    if (!isActive(found) || !dead(found)) return null;
    const m = machine({ ...d, from: found.from }, found);
    m.beat(); // it is this updater's now: the next one to look sees a live run
    try {
      return await finish(d, m, found);
    } catch (error) {
      m.letGo();
      throw error;
    }
  } finally {
    lock.release();
  }
}

async function finish(
  d: GuardDeps,
  m: Machine,
  found: Extract<
    UpdateRun,
    { phase: "checking" | "downloading" | "backingUp" | "switching" | "verifying" | "rollingBack" }
  >,
): Promise<Finished> {
  const link = { from: found.from, to: found.to, startedAt: found.startedAt };
  d.log(`Finishing the update to ${found.to} that stopped in ${found.phase}`);
  // A run that outlived a reboot: the machine, T3 Code and this gateway all started a moment ago, so its new version gets longer.
  const rebooted = !sameBoot(found.boot, d.boot ?? bootId());
  const grace = rebooted ? (d.rebootGraceMs ?? REBOOT_GRACE_MS) : (d.graceMs ?? MIN_GRACE_MS);
  const interrupted = () =>
    m.move<RunIn<"deferred">>({
      ...link,
      phase: "deferred",
      code: "interrupted",
      reason: "the update was interrupted before it switched, so nothing changed",
      t3: null,
    });
  switch (found.phase) {
    case "checking":
    case "downloading":
    case "backingUp":
      return interrupted();
    case "switching": {
      const at = await d.currentDir();
      if (!sameDir(at, d.versionDir(found.to))) return interrupted();
      const restart = d.managed ? await restartOnto(d, found.to) : null;
      return verifyOrRollBack(
        d,
        m,
        rebooted ? Math.max(d.verifyMs ?? VERIFY_MS, grace) : (d.verifyMs ?? VERIFY_MS),
        restart,
      );
    }
    case "verifying": {
      const left = Date.parse(found.deadline) - (d.now ?? (() => new Date()))().getTime();
      return verifyOrRollBack(d, m, Math.max(left, grace));
    }
    case "rollingBack":
      return rollBack(d, m, found.reason, found.backup, found.previousDir, found.t3, found.restored);
  }
}

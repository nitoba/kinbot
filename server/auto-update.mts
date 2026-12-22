// Settings → Updates → "Update automatically". The setting and what happened are kept in one small
// JSON file next to the app's other files, so they work with no browser open and survive the restart
// an update causes. The background check (startUpdateChecks) hands each answer to `consider`; this
// file decides whether now is a good time, and the gateway installs the same way its Update button does.
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { replaceFile } from "./safe-write.mts"; // Never through a link a bot put at a fixed name
import { isActive, isFinished, type UpdateRun } from "./update-run.mts"; // What the guarded updater says happened

/** An update that hasn't restarted us by then failed (on Linux the gateway can't see the updater exit). */
export const PENDING_MS = 30 * 60 * 1000;
/** How long a release waits for Bots to go quiet before the automatic update stops waiting for it. */
export const MAX_WAIT_MS = 24 * 60 * 60 * 1000;
const BUSY = new Set(["preparing", "queued", "starting", "running", "waiting"]);
/** Why a held-back release waits instead of being downloaded again at every check: until T3 Code changes, or a newer release. */
const HELD = ["t3-incompatible", "rolled-back", "no-way-back"];
/** What a release held back for having no way back tells the person to do. */
const UPDATE_BY_HAND =
  "run the installer again (curl -fsSL https://raw.githubusercontent.com/nitoba/kinbot/main/install.sh | sh)";

/** The fields of a T3 thread this file reads. */
export interface BotThread {
  id: string;
  projectId?: string | null;
  status: string;
  activityRunStatus?: string | null;
  pendingRuntimeRequest?: unknown;
  archivedAt?: string | null;
  lineage?: { rootThreadId?: string | null; parentThreadId?: string | null } | null;
}
/** The fields of a Bot this file reads. */
export interface BotRef {
  projectId?: string | null;
  mainThreadId?: string | null;
  adopted?: boolean;
  ownedThreadIds?: Iterable<string>;
}

// `deferred` is an update held back (T3 Code out of range or down); `reason` says why a rolled-back, failed or deferred one was.
export interface AutoUpdateNotice {
  kind: "updated" | "rolledBack" | "failed" | "waited" | "deferred";
  version: string;
  from: string;
  url: string;
  at: string;
  reason?: string;
}
/** What auto-update.json holds. */
export interface AutoUpdateState {
  auto: boolean;
  pending?: { from: string; to: string; url: string; at: string } | null;
  waiting?: { version: string; since: number } | null;
  skip?: string[];
  gaveUp?: string | null;
  notice?: AutoUpdateNotice | null;
  /** The release held back (for T3 Code, or because the guard rolled it back), and the T3 it was held back at: it is looked at again when T3 changes. */
  deferred?: { version: string; code: string; t3: string | null } | null;
}
export type AutoUpdateStore = ReturnType<typeof createAutoUpdateStore>;
/** The fields of an update check's answer (release.mts's UpdateStatus) this file reads. */
type CheckResult = {
  checkedAt?: string | null;
  error?: string | null;
  updateAvailable?: boolean;
  latest?: { version: string; url: string } | null;
};

/**
 * Bot threads that a restart would interrupt: running, or waiting on an approval or question.
 * A shared project still blocks an automatic restart while a thread there is busy.
 * The restart guard stays conservative even when routine ownership is unknown.
 */
export function busyBotThreads<T extends BotThread>(threads: T[], bots: BotRef[]): T[] {
  return botThreads(
    threads,
    bots.map(({ projectId, mainThreadId }) => ({ projectId, mainThreadId })),
  ).filter(
    (thread) =>
      !thread.archivedAt &&
      (Boolean(thread.pendingRuntimeRequest) || BUSY.has(thread.activityRunStatus ?? thread.status)),
  );
}

/** Find a thread's owner by explicit identity or lineage, then by a Kinbot-managed project. */
export function botThreadOwner<T extends BotRef>(bots: T[]) {
  const projects = new Map<string, T>();
  const roots = new Map<string, T>();
  for (const bot of bots) {
    if (bot.projectId && !bot.adopted) projects.set(bot.projectId, bot);
    if (bot.mainThreadId) roots.set(bot.mainThreadId, bot);
    for (const id of bot.ownedThreadIds ?? []) roots.set(id, bot);
  }
  return (thread: Pick<BotThread, "id" | "projectId" | "lineage">): T | undefined =>
    roots.get(thread.id) ??
    roots.get(thread.lineage?.rootThreadId ?? "") ??
    roots.get(thread.lineage?.parentThreadId ?? "") ??
    projects.get(thread.projectId ?? "");
}

export function botThreads<T extends Pick<BotThread, "id" | "projectId" | "lineage">>(
  threads: T[],
  bots: BotRef[],
): T[] {
  return threads.filter(botThreadOwner(bots));
}

/** How long a lock on auto-update.json is believed held; a process that died holding it lets go after this. */
const STORE_LOCK_STALE_MS = 10_000;
const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;
/** Windows refuses a name whose file is still being deleted: a lock its holder is letting go of, not one that can't be made. */
const lettingGo = (error: unknown) =>
  process.platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes(errorCode(error) ?? "");
/** Removes `file`, or the empty folder at its name (a bot can write the folder it is in). False when a full folder is there. */
async function remove(file: string): Promise<boolean> {
  const st = await fs.lstat(file).catch(() => null);
  if (!st) return true;
  if (!st.isDirectory()) return fs.rm(file, { force: true }).then(() => true);
  return fs.rmdir(file).then(
    () => true,
    (error) => errorCode(error) === "ENOENT",
  );
}
const ageOf = (file: string) =>
  fs.lstat(file).then(
    (st) => Date.now() - st.mtimeMs,
    () => 0,
  );
/**
 * Removes the stale `lock` when it is still stale, one process at a time: two that both saw it stale would otherwise each remove it,
 * the second taking the lock the first had just made. Who makes `<lock>.steal` (O_EXCL) looks again and removes it; the others wait.
 * False when the lock can't be removed (a full folder at its name).
 */
async function stealStale(lock: string): Promise<boolean> {
  const steal = `${lock}.steal`;
  try {
    await (await fs.open(steal, "wx")).close();
  } catch (error) {
    if (lettingGo(error)) return true; // looked at again on the next turn
    if (errorCode(error) !== "EEXIST") throw error;
    // Its maker died between making it and removing it: let it go, and try again on the next turn.
    if ((await ageOf(steal)) > STORE_LOCK_STALE_MS && !(await remove(steal))) return false;
    return true;
  }
  try {
    return (await ageOf(lock)) > STORE_LOCK_STALE_MS ? await remove(lock) : true;
  } finally {
    await fs.rm(steal, { force: true });
  }
}
/**
 * (#85) `work` with `lock` made (O_EXCL), so a change in one process never lands on a copy another process is about to write
 * back. A lock older than STORE_LOCK_STALE_MS is a holder that died: taken over. Waits at most twice that, then works anyway: a
 * change that may race is better than one that never happens. So does a lock that can't be taken at all (a full folder at its name).
 */
async function withProcessLock<T>(lock: string, work: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 2 * STORE_LOCK_STALE_MS;
  let held = false;
  while (!held) {
    try {
      await (await fs.open(lock, "wx")).close();
      held = true;
    } catch (error) {
      if (lettingGo(error) && Date.now() <= deadline) {
        await pause();
        continue;
      }
      if (errorCode(error) !== "EEXIST" || Date.now() > deadline) break;
      const st = await fs.lstat(lock).catch(() => null);
      // A folder is never a lock this code made: a bot can write the folder auto-update.json is in.
      const free = st?.isDirectory()
        ? await remove(lock)
        : !st || Date.now() - st.mtimeMs <= STORE_LOCK_STALE_MS || (await stealStale(lock));
      if (!free) {
        console.warn(`${lock} is a folder with files in it, so auto-update.json is written without its lock.`);
        break;
      }
      if (st && !st.isDirectory()) await pause();
    }
  }
  try {
    return await work();
  } finally {
    if (held) await fs.rm(lock, { force: true });
  }
}

// (#144) `beforeWrite` runs before every write; in the keys' folder it is `assertAppKeys` (auto-update-file.mts).
export function createAutoUpdateStore(file: string, { beforeWrite = () => {} }: { beforeWrite?: () => void } = {}) {
  // Read from the file every time, never a copy kept in memory: `kinbot rollback` writes its skip from another process, and a
  // gateway that wrote back the copy it held would undo it (#84, L2).
  const read = async (): Promise<AutoUpdateState> => ({
    auto: false,
    ...(JSON.parse(await fs.readFile(file, "utf8").catch(() => "{}")) || {}),
  });
  let chain: Promise<unknown> = Promise.resolve();
  const store = {
    read,
    /** Apply `change(state)` and save; changes run one at a time, each on what the file holds when it runs. */
    update(change: (state: AutoUpdateState) => Partial<AutoUpdateState>): Promise<AutoUpdateState> {
      const next = chain.then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        // (#85) The gateway and `kinbot rollback` or `kinbot update` (other processes) change this file too; one at a time.
        return withProcessLock(`${file}.lock`, async () => {
          const s = await read();
          const state = { ...s, ...change(s) };
          beforeWrite();
          await replaceFile(file, JSON.stringify(state, null, 2) + "\n");
          return state;
        });
      });
      chain = next.catch(() => {});
      return next;
    },
    /**
     * a new install updates itself. Called once, on the gateway's first start ever (its data folder didn't exist),
     * and only when the user hasn't chosen yet: no file means no choice. An install that already ran keeps what it has,
     * on or off, and the switch in Settings → Updates still wins from then on.
     */
    async seedNewInstall(): Promise<AutoUpdateState> {
      if (existsSync(file)) return read();
      return store.update(() => ({ auto: true }));
    },
    /** Never install `version` on its own again: the user went back from it (`kinbot rollback`). A newer release still comes. */
    skip: (version: string) =>
      store.update((cur) => ({ pending: null, waiting: null, skip: [...new Set([...(cur.skip ?? []), version])] })),
    /**
     * An updater for `version` was turned away by the lock (another update, or `kinbot rollback`, held it): the release was never
     * tried, so the pending update is let go and the next check looks at it again, never counted as failed. Not while `run` says an
     * updater for that same release is going (that one is the update, and it was this one that was turned away).
     */
    turnedAway: (version: string, run: UpdateRun | null) =>
      store.update((cur) =>
        cur.pending?.to === version && !(run?.to === version && isActive(run)) ? { pending: null } : {},
      ),
  };
  return store;
}

/**
 * `install(version)` starts the updater (download, SHA256SUMS, swap, restart, roll back) and resolves
 * once it's running; `onExit` from the gateway reports an updater that ended while this process lives,
 * which only happens when it failed before swapping. `isBusy()` resolves to the busy Bot threads.
 */
export function createAutoUpdater({
  store,
  version,
  isBusy,
  install,
  installed = () => false,
  outcome = () => null,
  t3Version = async () => null,
  now = Date.now,
  maxWaitMs = MAX_WAIT_MS,
  log = () => {},
}: {
  store: AutoUpdateStore;
  version: string;
  isBusy: () => Promise<unknown[]>;
  install: (version: string) => Promise<unknown>;
  installed?: (version: string) => boolean;
  /** What the guarded updater wrote about its last run (update-run.json). */
  outcome?: () => UpdateRun | null;
  /** The T3 Code version now, so a release held back for it is tried again when it changes. */
  t3Version?: () => Promise<string | null>;
  now?: () => number;
  maxWaitMs?: number;
  log?: (line: string) => void;
}) {
  let lastCheckedAt: string | null = null,
    running = false,
    settledBefore = false;

  /**
   * The guarded updater's run for some other release, going now or finished since `since` (when this release's update was
   * started). The one updater at a time (the lock) turns a second one away, so this release's updater was refused, not defeated:
   * the release itself was never tried.
   */
  function turnedAwayBy(to: string, since: string) {
    const other = outcome();
    return other && other.to !== to && (isActive(other) || Date.parse(other.at) >= Date.parse(since)) ? other : null;
  }

  /**
   * An update this gateway began (or its predecessor did) either worked (we run its version), ended in the guarded
   * updater's own verdict (rolled back, held back, failed before the switch), or is still going. Runs at start-up
   * and every minute after, so a held-back update shows up when it ends, not when the gateway next restarts.
   */
  async function settle() {
    const starting = !settledBefore; // the first look since this gateway began: whatever updater it knew about is gone
    settledBefore = true;
    const s = await store.read();
    if (!s.pending) return s;
    const { from, to, url } = s.pending;
    const at = new Date(now()).toISOString();
    // The guarded updater's verdict, with its reason, when it has one for this release.
    const run = outcome()?.to === to ? outcome() : null;
    // Still going: the new version may have booted while it is checked, and the check isn't over until the guard says so.
    if (run && isActive(run)) return s;
    if (version === to) {
      // The guard undid it, and this gateway is about to be replaced by the one it put back: it says nothing.
      if (run?.phase === "rolledBack") return s;
      log(`auto-update: now running ${to} (was ${from})`);
      return store.update(() => ({
        pending: null,
        waiting: null,
        deferred: null,
        notice: { kind: "updated", version: to, from, url, at },
      }));
    }
    if (run && isFinished(run) && run.phase !== "done") {
      running = false; // the updater ended without restarting us: this gateway may look again
      const reason = run.reason;
      if (run.phase === "deferred" && run.code === "no-way-back") {
        // Nothing was tried, so nothing failed: this install keeps no copy of the version it runs, so an update it can't undo is
        // never made on its own. Held until a newer release (it would be downloaded in full every check), and the person is told.
        log(`auto-update: ${to} is waiting: ${reason}`);
        const same = s.deferred?.version === to && s.deferred.code === run.code;
        return store.update(() => ({
          pending: null,
          waiting: null,
          deferred: { version: to, code: run.code, t3: null },
          ...(same
            ? {}
            : {
                notice: {
                  kind: "deferred" as const,
                  version: to,
                  from: version,
                  url,
                  at,
                  reason: `${reason}. Update by hand: ${UPDATE_BY_HAND}`,
                },
              }),
        }));
      }
      if (run.phase === "deferred" && (run.code === "t3-incompatible" || run.code === "t3-down")) {
        const same = s.deferred?.version === to && s.deferred.code === run.code && s.deferred.t3 === run.t3;
        log(`auto-update: ${to} is waiting: ${reason}`);
        return store.update(() => ({
          pending: null,
          waiting: null,
          deferred: { version: to, code: run.code, t3: run.t3 },
          ...(same ? {} : { notice: { kind: "deferred" as const, version: to, from: version, url, at, reason } }),
        }));
      }
      if (run.phase === "rolledBack") {
        // Not tried again until a newer release comes, or T3 Code changes (consider reads this, and the run itself).
        log(`auto-update: ${to} didn't work, rolled back: ${reason}; staying on ${version}`);
        return store.update(() => ({
          pending: null,
          waiting: null,
          deferred: { version: to, code: "rolled-back", t3: run.t3 ?? null },
          notice: { kind: "rolledBack", version: to, from: version, url, at, reason },
        }));
      }
      log(`auto-update: ${to} failed: ${reason}; staying on ${version}`);
      return store.update((cur) => ({
        pending: null,
        waiting: null,
        skip: [...new Set([...(cur.skip ?? []), to])],
        notice: { kind: "failed", version: to, from: version, url, at, reason },
      }));
    }
    // No verdict from the updater about this release. It may not have written one yet (still looking for the release), or have been
    // turned away by another update; only at start-up, or once it has had PENDING_MS, does that count as the release having failed.
    const other = turnedAwayBy(to, s.pending.at);
    if (other) {
      if (isActive(other)) return s; // another update is going: this release waits its turn
      log(`auto-update: ${to} was turned away while ${other.to} updated; it will be looked at again`);
      return store.update(() => ({ pending: null }));
    }
    if (!starting && now() - Date.parse(s.pending.at) < PENDING_MS) return s;
    // Still on the old version: the new one was installed and didn't start (rolled back), or never got that far.
    const kind = installed(to) ? "rolledBack" : "failed";
    log(`auto-update: ${to} ${kind === "rolledBack" ? "didn't start, rolled back" : "failed"}; staying on ${version}`);
    return store.update((cur) => ({
      pending: null,
      waiting: null,
      skip: [...new Set([...(cur.skip ?? []), to])],
      notice: { kind, version: to, from: version, url, at },
    }));
  }

  /** Called with every answer from the background check; acts at most once per new check. */
  async function consider(result: CheckResult | null | undefined) {
    if (!result?.checkedAt || result.checkedAt === lastCheckedAt) return;
    lastCheckedAt = result.checkedAt;
    let s = await store.read();
    if (s.pending && now() - Date.parse(s.pending.at) >= PENDING_MS) {
      await failed(s.pending.to, new Error("it didn't finish"));
      s = await store.read();
    }
    if (!s.auto || running || s.pending) return;
    if (result.error || !result.updateAvailable || !result.latest) return;
    const target = result.latest.version,
      url = result.latest.url;
    if (s.skip?.includes(target) || s.gaveUp === target) return;
    // a release held back for T3 Code, or rolled back by the guard, waits for T3 Code to change (or a newer release), so it isn't
    // downloaded again every check. The guard's own run says so too, whatever this file was told: a gateway that settled early, or never.
    const last = outcome();
    const heldAt =
      s.deferred?.version === target && HELD.includes(s.deferred.code)
        ? s.deferred.t3
        : last?.to !== target
          ? undefined
          : last.phase === "rolledBack"
            ? (last.t3 ?? null)
            : last.phase === "deferred" && last.code === "no-way-back"
              ? null
              : undefined;
    // A T3 Code that wasn't known then (null) is held until a newer release: that it shows a version now is no evidence this one works.
    if (heldAt !== undefined && (heldAt === null || heldAt === (await t3Version().catch(() => null)))) return;
    const since = s.waiting?.version === target ? s.waiting.since : now();
    let busy;
    try {
      busy = await isBusy();
    } catch (error) {
      busy = [{ id: `unknown (${error instanceof Error ? error.message : error})` }];
    }
    if (busy.length) {
      if (now() - since >= maxWaitMs) {
        log(
          `auto-update: Bots stayed busy for ${Math.round((now() - since) / 3600000)}h; not waiting for ${target} any longer`,
        );
        await store.update(() => ({
          waiting: null,
          gaveUp: target,
          notice: { kind: "waited", version: target, from: version, url, at: new Date(now()).toISOString() },
        }));
      } else {
        log(
          `auto-update: ${target} is ready, waiting for ${busy.length} busy Bot thread${busy.length === 1 ? "" : "s"}`,
        );
        await store.update(() => ({ waiting: { version: target, since } }));
      }
      return;
    }
    running = true;
    try {
      await store.update(() => ({
        waiting: null,
        pending: { from: version, to: target, url, at: new Date(now()).toISOString() },
      }));
      log(`auto-update: nothing is busy, updating ${version} → ${target}`);
      await install(target);
    } catch (error) {
      await failed(target, error);
    }
  }

  /** The updater ended without restarting us (download or checksum failed): don't retry that release. */
  async function failed(target: string, error: unknown) {
    running = false;
    const s = await store.read();
    if (s.pending?.to !== target) return;
    // The updater's own verdict wins, whatever its exit code: held back is not given up on, and a run still going isn't over.
    const run = outcome();
    if (run?.to === target) {
      await settle();
      return;
    }
    if (turnedAwayBy(target, s.pending.at)) {
      // Another update's run is going, or finished since: our updater was turned away. The release is still wanted; it is looked at again at the next check.
      log(`auto-update: ${target} waits: another update was running`);
      await store.update(() => ({ pending: null }));
      return;
    }
    log(`auto-update: ${target} failed: ${error instanceof Error ? error.message : error}`);
    await store.update((cur) => ({
      pending: null,
      skip: [...new Set([...(cur.skip ?? []), target])],
      notice: {
        kind: "failed",
        version: target,
        from: version,
        url: cur.pending!.url,
        at: new Date(now()).toISOString(),
      },
    }));
  }

  return {
    settle,
    consider,
    failed,
    async status() {
      const s = await store.read();
      return { auto: Boolean(s.auto), waiting: s.waiting ?? null, notice: s.notice ?? null };
    },
    /** Turning it on (again) gives a release that was given up on another chance. */
    setAuto: (auto: unknown) => store.update(() => ({ auto: Boolean(auto), waiting: null, gaveUp: null })),
    dismiss: (at?: string | null) =>
      store.update((cur) => (cur.notice && (!at || cur.notice.at === at) ? { notice: null } : {})),
  };
}

export const versionInstalled = (versionsDir: string) => (v: string) =>
  existsSync(path.join(versionsDir, v, ".install-complete"));

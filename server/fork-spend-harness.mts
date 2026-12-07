// fork: a fake T3 around `createSpendGuard`, shared by the spend guard's tests. `world` is T3 as the guard sees it: the
// ledger, the routines, what the guard asked of it, and the knobs a test turns to make T3 slow, away or half-broken.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PriceBook } from "../shared/spend.mts";
import type { UsageEntry } from "./bot-usage.mts";
import { createSpendGuard, type GuardTask, type GuardThread, type SpendNotice } from "./fork-spend.mts";
import type { LiveRun } from "./fork-spend-live.mts";

export const DAY = "2026-12-07";
export const NOW = Date.parse(`${DAY}T12:00:00Z`);
// One million input tokens cost $1 and one million output tokens $5, so a test says its dollars in tokens.
export const PRICES: PriceBook = { priced: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 } };

let serial = 0;
export const usd = (dollars: number, over: Partial<UsageEntry> = {}): UsageEntry => ({
  key: `k${++serial}`,
  day: DAY,
  bot: "scout",
  source: "you",
  model: "priced",
  input: dollars * 1_000_000,
  cached: 0,
  cacheWrite: 0,
  output: 0,
  thread: "main",
  ...over,
});

export type HarnessOptions = {
  tasks?: GuardTask[];
  prices?: PriceBook;
  ownerOf?: (thread: GuardThread) => string | null;
  /** What T3 says a run has used so far. Without it the guard has no live reading, as for a gateway without the probe. */
  live?: (threadId: string, runId: string | null) => LiveRun | null | Promise<LiveRun | null>;
  settleDelayMs?: number;
  liveEveryMs?: number;
};

/** A run that reports usage: `dollars` is what its running turn has cost so far, at the harness prices. */
export const liveRun = (dollars: number, over: Partial<LiveRun> = {}, key = "live-turn"): LiveRun => ({
  task: null,
  turns: dollars
    ? [{ key, model: "priced", tokens: { input: dollars * 1_000_000, cached: 0, cacheWrite: 0, output: 0 } }]
    : [],
  reported: true,
  mark: dollars * 1_000_000,
  pendingBackground: false,
  ...over,
});

export async function harness(opts: HarnessOptions = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "fork-spend-"));
  const file = path.join(dir, "spend-caps.json");
  const world = {
    entries: [] as UsageEntry[],
    tasks: opts.tasks ?? [
      { id: "daily", title: "Daily", enabled: true, threadId: null },
      { id: "weekly", title: "Weekly", enabled: true, threadId: null },
      { id: "off-by-user", title: "Off", enabled: false, threadId: null },
    ],
    notices: [] as SpendNotice[],
    interrupts: [] as string[],
    switches: [] as string[],
    /** Every call the guard made to T3, in order: "interrupt:<thread>:<run>" and "switch:<task>:<on|off>". */
    calls: [] as string[],
    clock: NOW,
    failSwitch: false,
    /** Routines whose switch T3 refuses, while the others work. */
    failFor: new Set<string>(),
    /** T3 can't be reached: reading the routines and switching one both fail. */
    t3down: false,
    /** T3 answers, but with no routines (it is still starting). */
    t3empty: false,
    failInterrupt: false,
    /** Runs just before T3 would switch a routine: a test reads the guard's file here, to see what was written ahead. */
    beforeSwitch: null as null | ((id: string, enabled: boolean) => Promise<void>),
    reads: 0,
    /** How many times the guard asked T3 about a running thread, and who owns a thread. */
    probes: 0,
    ownerCalls: 0,
    /** What T3 says the prices are now, over the harness's own: `{}` is T3 restarting, with nothing priced yet. */
    prices: null as PriceBook | null,
    /** Price reads, for a test that counts how often the guard asks T3 for them. */
    priceReads: 0,
    /** How many times the guard asked the gateway to refresh the usage ledger for a view. */
    beforeViews: 0,
  };
  const make = () =>
    createSpendGuard({
      file,
      ledger: { entries: async () => world.entries },
      refresh: async () => {},
      prices: async () => {
        world.priceReads += 1;
        return world.prices ?? opts.prices ?? PRICES;
      },
      tasks: async () => {
        world.reads += 1;
        if (world.t3down) throw new Error("T3 is away");
        if (world.t3empty) return [];
        return world.tasks.map((task) => ({ ...task }));
      },
      tasksOfBot: async (slug, tasks) => (slug === "scout" ? tasks.map((task) => task.id) : []),
      ownerOf: async (thread) => {
        world.ownerCalls += 1;
        return opts.ownerOf ? opts.ownerOf(thread) : thread.id.startsWith("main") ? "scout" : null;
      },
      ...(opts.live
        ? {
            live: async (threadId: string, runId: string | null) => {
              world.probes += 1;
              return opts.live!(threadId, runId);
            },
          }
        : {}),
      t3: {
        setTaskEnabled: async (id, enabled) => {
          await world.beforeSwitch?.(id, enabled);
          if (world.t3down || world.failSwitch || world.failFor.has(id)) throw new Error("T3 is away");
          world.calls.push(`switch:${id}:${enabled ? "on" : "off"}`);
          world.switches.push(`${id}:${enabled}`);
          const task = world.tasks.find((entry) => entry.id === id);
          if (task) task.enabled = enabled;
        },
        interrupt: async (threadId, runId) => {
          if (world.failInterrupt) throw new Error("T3 is away");
          world.calls.push(`interrupt:${threadId}:${runId}`);
          world.interrupts.push(`${threadId}:${runId}`);
        },
      },
      beforeView: async () => void (world.beforeViews += 1),
      notify: async (notice) => void world.notices.push(notice),
      zone: async () => "UTC",
      now: () => world.clock,
      settleDelayMs: opts.settleDelayMs ?? 0,
      ...(opts.liveEveryMs !== undefined ? { liveEveryMs: opts.liveEveryMs } : {}),
      log: () => {},
    });
  const cleanup = async () => {
    // The guard's own timers (a settle after an event) may still be writing its file: let them end, then remove the folder.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 });
  };
  return { world, file, guard: make(), reopen: make, cleanup };
}

export const running = (id: string, runId = "run-1", over: Partial<GuardThread> = {}): GuardThread => ({
  id,
  status: "running",
  activityRunStatus: "running",
  activeRunId: runId,
  ...over,
});
export const idle = (id: string): GuardThread => ({ id, status: "idle", activityRunStatus: null, activeRunId: null });
export const settleLoop = () => new Promise((resolve) => setTimeout(resolve, 20));
/** Waits for something the guard does on its own timers (a settle after an event), instead of guessing how long it takes. */
export async function until(done: () => boolean, label = "the guard to act", ms = 3000) {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

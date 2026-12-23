// Spend, and the caps that stop it (issues #55 and #56). This is the one place the gateway reads what bots cost and
// acts on a cap:
//
// - `buildSpendView` is the pure read the app shows: spend per bot, chat and routine run, and every cap's standing.
// - `createSpendGuard` keeps the caps (`spend-caps.json`), judges them with the state machine in `spend-cap.mts`
//   after every finished turn, and carries the answer out: it interrupts the run, switches routines off in T3, tells the
//   person once, and keeps T3's scheduler and its own state the same (`reconcile`).
//
// T3 stays the scheduler and the runtime. The guard only asks it to interrupt a run or to switch a routine, and reads
// back what it did.
import { promises as fs } from "node:fs";
import path from "node:path";
import { capKey, parseCapKey, type CapRecord, type CapScope, type PauseCause } from "../shared/spend-cap.mts";
import {
  EMPTY_PRICES,
  inScope,
  monthKey,
  priceBookFromT3,
  spendByRun,
  spendOf,
  windowSpend,
  type PriceBook,
  type CapView,
  type Spend,
  type SpendDisplay,
  type SpendEntry,
  type SpendView,
} from "../shared/spend.mts";
import { dayIn, type UsageEntry } from "./bot-usage.mts";
import { firstRead } from "./first-read.mts";
import { replaceFile } from "./safe-write.mts";
import type { LiveRun, LiveTurn } from "./spend-live.mts";
import {
  DEFAULT_ANOMALY_LIMITS,
  DEFAULT_THRESHOLDS,
  detectAnomaly,
  newCapRecord,
  stepCap,
  type CapEffect,
  type CapEvent,
  type CapThresholds,
} from "./spend-cap.mts";

/** A ledger entry as the model reads it. */
export const spendEntry = (entry: UsageEntry): SpendEntry => ({
  bot: entry.bot,
  day: entry.day,
  model: entry.model,
  tokens: { input: entry.input, cached: entry.cached, cacheWrite: entry.cacheWrite, output: entry.output },
  ...(entry.thread ? { thread: entry.thread } : {}),
  ...(entry.task ? { task: entry.task } : {}),
  ...(entry.run ? { run: entry.run } : {}),
});

// ---- The prices T3 states ----

type Call = (tag: string, payload: Record<string, unknown>) => Promise<unknown>;

const EMPTY_BOOK_MS = 5 * 60_000;
/** A read T3 didn't answer is asked again this soon: it may be restarting, and not for minutes. */
const FAILED_READ_MS = 15_000;

/**
 * The price book from T3, read at most every `ttlMs`. A read T3 answered with nothing priced is an empty book (kept five
 * minutes). A read it did not answer keeps the prices it last gave (an empty book only if it never gave any) and is asked
 * again within seconds, so a restarting T3 is never taken for one that stopped pricing.
 */
export function createPriceSource({
  call,
  today,
  ttlMs = 10 * 60_000,
  now = Date.now,
}: {
  call: Call;
  today: () => Promise<{ day: string; zone: string }>;
  ttlMs?: number;
  now?: () => number;
}) {
  let cached: { until: number; book: PriceBook } | null = null;
  let lastGiven: PriceBook | null = null;
  return async (): Promise<PriceBook> => {
    if (cached && now() < cached.until) return cached.book;
    const { day, zone } = await today();
    const since = new Date(Date.parse(`${day}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
    let failed = false;
    const unanswered = () => {
      failed = true;
      return null;
    };
    const [config, summary] = await Promise.all([
      call("server.getConfig", {}).catch(unanswered),
      call("server.getUsageSummary", { sinceDay: since, untilDay: day, timeZone: zone, provisional: true }).catch(
        unanswered,
      ),
    ]);
    const settings = (config as { settings?: Record<string, unknown> } | null)?.settings;
    const book = priceBookFromT3({
      overrides: settings?.usagePriceOverrides,
      aliases: settings?.usageModelAliases,
      buckets: (summary as { buckets?: unknown } | null)?.buckets,
    });
    if (failed) {
      const kept = lastGiven ?? book;
      cached = { until: now() + FAILED_READ_MS, book: kept };
      return kept;
    }
    lastGiven = book;
    // An empty answer is not remembered for the whole ttl, T3 may simply not be ready yet; but for a few minutes, not
    // seconds: a person with no priced model must not make T3 answer two reads every time the app looks.
    cached = { until: now() + (Object.keys(book).length ? ttlMs : Math.min(ttlMs, EMPTY_BOOK_MS)), book };
    return book;
  };
}

// ---- What the app reads ----

const RUNS_PER_TASK = 30;

/** The latest run of a routine: the last entry that names a run of it (the ledger appends as turns arrive). */
export const lastRunOf = (task: string, entries: readonly SpendEntry[]): string | undefined =>
  entries.findLast((entry) => entry.task === task && entry.run)?.run;

/**
 * The spend a cap counts, and the period it counts it in. A bot: this month. A routine: its latest run, unless that is
 * `record.after`: the run that had already finished when the cap was made, which no limit existed for. A routine paused
 * by its budget stays on the run that paused it: a run T3 starts afterwards (and the guard stops) is not a new period,
 * so it can't lift the pause; only a person's action does.
 */
export function capSpend(
  scope: CapScope,
  entries: readonly SpendEntry[],
  prices: PriceBook,
  today: string,
  record?: Pick<CapRecord, "after" | "period" | "state">,
): { period: string; spend: Spend } {
  if (scope.kind === "bot") {
    const month = monthKey(today);
    return {
      period: month,
      spend: spendOf(
        entries.filter((entry) => entry.bot === scope.bot && monthKey(entry.day) === month),
        prices,
      ),
    };
  }
  const pinned = record?.state.phase === "paused" && record.period !== "none" ? record.period : undefined;
  const run = pinned ?? lastRunOf(scope.task, entries);
  if (!run || run === record?.after) return { period: "none", spend: spendOf([], prices) };
  return {
    period: run,
    spend: spendOf(
      entries.filter((e) => inScope(e, { kind: "routine-run", task: scope.task, run })),
      prices,
    ),
  };
}

export function buildSpendView({
  entries,
  prices,
  today,
  zone,
  caps,
  stallMinutes,
  live = {},
}: {
  entries: readonly SpendEntry[];
  prices: PriceBook;
  today: string;
  zone: string;
  caps: Record<string, CapRecord>;
  stallMinutes: number;
  /** By routine: whether its provider reports usage while a run goes. */
  live?: Record<string, "reported" | "none">;
}): SpendView {
  const byBot = new Map<string, SpendEntry[]>();
  const byChat = new Map<string, SpendEntry[]>();
  const tasks = new Set<string>();
  const chatSince = new Date(Date.parse(`${today}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
  for (const entry of entries) {
    byBot.set(entry.bot, [...(byBot.get(entry.bot) ?? []), entry]);
    if (entry.thread && entry.day >= chatSince) byChat.set(entry.thread, [...(byChat.get(entry.thread) ?? []), entry]);
    if (entry.task) tasks.add(entry.task);
  }
  const runs: SpendView["runs"] = {};
  for (const task of tasks) {
    const perRun = spendByRun(entries, prices, task);
    runs[task] = Object.fromEntries(Object.entries(perRun).slice(-RUNS_PER_TASK));
  }
  const capViews: Record<string, CapView> = {};
  for (const [key, record] of Object.entries(caps)) {
    const scope = parseCapKey(key);
    if (!scope || record.removed) continue;
    const { spend } = capSpend(scope, entries, prices, today, record);
    capViews[key] = {
      key,
      limitUsd: record.limitUsd,
      period: record.period,
      state: record.state,
      spentUsd: spend.usd,
      unpricedTokens: spend.unpricedTokens,
      ...(record.warnSeenAt ? { warnSeenAt: record.warnSeenAt } : {}),
      ...(scope.kind === "routine" && live[scope.task] ? { live: live[scope.task] } : {}),
    };
  }
  return {
    today,
    zone,
    pricedModels: Object.keys(prices).length,
    bots: Object.fromEntries([...byBot].map(([bot, list]) => [bot, windowSpend(list, prices, today)])),
    chats: Object.fromEntries(
      [...byChat].map(([thread, list]) => [thread, { bot: list[0]!.bot, spend: spendOf(list, prices) }]),
    ),
    runs,
    caps: capViews,
    stallMinutes,
  };
}

// ---- The guard ----

export type { LiveRun };

export type SpendNotice =
  | { kind: "warned"; key: string; reason: string }
  /** A run was stopped for making no progress; the bot itself is not paused. */
  | { kind: "stopped"; key: string; reason: string }
  | { kind: "paused"; key: string; cause: PauseCause; reason: string }
  | { kind: "resumed"; key: string };

export type GuardTask = {
  id: string;
  title?: string;
  projectId?: string | null;
  enabled: boolean;
  threadId?: string | null;
  threadMode?: string | null;
};

export type GuardThread = {
  id: string;
  status: string;
  activityRunStatus?: string | null;
  activeRunId?: string | null;
  latestRunId?: string | null;
  archivedAt?: string | null;
  /** The run waits on another thread: it is not stuck. */
  blockedOnThreadWait?: boolean;
};

export type ShellEvent = {
  kind?: string;
  snapshot?: { threads?: GuardThread[] } | null;
  thread?: GuardThread;
  threadId?: string;
};

/** A cap the person has. A removed one only waits to switch routines back on, and holds nothing. */
const standing = (record: CapRecord | undefined): CapRecord | undefined =>
  record && !record.removed ? record : undefined;

/**
 * T3 sent no prices (it may be restarting) and the period has tokens, so its spend counted as $0: a person's new limit or
 * "Continue anyway" can't be checked against it. Asking them to try again is better than lifting a pause that the next
 * judge, with prices, would put back.
 */
function needPrices(prices: PriceBook, spend: Spend) {
  if (Object.keys(prices).length || spend.unpricedTokens === 0) return;
  throw Object.assign(
    new Error("T3 hasn't sent its prices yet, so this can't be checked against what was spent. Try again in a moment."),
    { status: 503 },
  );
}

type GuardState = { version: 1; stallMinutes: number; caps: Record<string, CapRecord> };
const ACTIVE = new Set(["preparing", "queued", "starting", "running"]);
const MAX_LIMIT_USD = 1_000_000;
const SETTLE_DELAY_MS = 1_500;
/** A run that is going is looked at again no sooner than this, not on every item it writes. */
const LIVE_EVERY_MS = 15_000;
/** T3 answering "no routines" this long, with nothing else in between, is believed. */
const EMPTY_TRUSTED_MS = 2 * 60_000;
/** A second stalled run of one bot within this long pauses the bot; the first only stops its own run. */
const STALL_WINDOW_MS = 60 * 60_000;

export type SpendGuardDeps = {
  file: string;
  ledger: { entries(): Promise<readonly UsageEntry[]> };
  /** Reads the usage of one thread (of the bot that owns it) into the ledger, so a cap is judged on what a turn just cost. */
  refresh: (threadId: string, bot: string) => Promise<void>;
  prices: () => Promise<PriceBook>;
  /** T3's routines now. Fails when T3 can't be reached; the guard then keeps what it knew. */
  tasks: () => Promise<GuardTask[]>;
  /** The routines that belong to a bot. */
  tasksOfBot: (slug: string, tasks: readonly GuardTask[]) => Promise<readonly string[]>;
  /** The bot a thread belongs to, or null. */
  ownerOf: (thread: GuardThread) => Promise<string | null>;
  /** Where a limit warns and pauses (Settings › Usage and limits). Absent, or one that fails: 80% and 100%, as a cap always did. */
  thresholds?: () => Promise<CapThresholds>;
  /** The unit money is shown and typed in (Settings › Usage and limits). Absent: dollars. */
  display?: () => Promise<SpendDisplay>;
  t3: {
    setTaskEnabled: (id: string, enabled: boolean) => Promise<unknown>;
    interrupt: (threadId: string, runId: string) => Promise<unknown>;
  };
  /**
   * What T3 says one run has used so far, who started it, and whether it moved (see spend-live.mts). Without it a
   * run is judged only when a turn finishes.
   */
  live?: (threadId: string, runId: string | null) => Promise<LiveRun | null>;
  /** How often a running thread may be looked at (default 15 s). */
  liveEveryMs?: number;
  notify: (notice: SpendNotice) => Promise<void>;
  zone: () => Promise<string>;
  /** Called before the view is read, so the ledger is not older than a pass can make it (the gateway refreshes a stale one). */
  beforeView?: () => Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
  /** How long a turn that just finished waits for T3 to write its usage before the cap is judged. */
  settleDelayMs?: number;
};

export function createSpendGuard(deps: SpendGuardDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  let state: GuardState | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  /** One thing at a time: a cap changes only inside here, so two callers cannot pause or resume twice. */
  const serial = <T,>(work: () => Promise<T>): Promise<T> => {
    const next = chain.then(work, work);
    chain = next.catch(() => {});
    return next;
  };

  const load = firstRead(() => state, readStore);
  async function readStore(): Promise<GuardState> {
    try {
      const saved = JSON.parse(await fs.readFile(deps.file, "utf8")) as Partial<GuardState>;
      if (saved.version !== 1 || !saved.caps || typeof saved.caps !== "object") throw new Error("not a caps file");
      state = {
        version: 1,
        stallMinutes: Number.isFinite(saved.stallMinutes) && saved.stallMinutes! > 0 ? saved.stallMinutes! : 20,
        caps: saved.caps,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        // Never overwrite a file that could not be read: that would drop every cap on the next save.
        await fs.rename(deps.file, `${deps.file}.broken`).catch(() => {});
        log(`spend: caps file unreadable; kept as ${path.basename(deps.file)}.broken`);
      }
      state = { version: 1, stallMinutes: 20, caps: {} };
    }
    return state;
  }
  const save = async () => {
    await fs.mkdir(path.dirname(deps.file), { recursive: true, mode: 0o700 });
    await replaceFile(deps.file, `${JSON.stringify(state, null, 2)}\n`, 0o600);
  };

  const today = async () => ({ zone: await deps.zone(), day: dayIn(await deps.zone(), now()) });
  /** Where a limit warns and pauses now. A read that fails leaves a cap with the thresholds it always had. */
  const thresholds = async (): Promise<CapThresholds> =>
    (await deps.thresholds?.().catch(() => null)) ?? DEFAULT_THRESHOLDS;
  const liveEvery = deps.liveEveryMs ?? LIVE_EVERY_MS;

  // The shell: which threads are running, for whom, and since when.
  type Watched = {
    owner: string;
    runId: string | null;
    startedAt: number;
    lastProgressAt: number;
    /** T3 has the run waiting its turn, or waiting on another thread: that is not being stuck. */
    waiting: boolean;
    /** The routine whose message started the run, once T3 has said. */
    task: string | null;
    /** What the run's unfinished turns have used so far (the last live look). */
    turns: LiveTurn[];
    /** The last "tokens used so far" reading; a change is progress. */
    mark: number | null;
    /** T3 still tracks background work for the run's thread. */
    background: boolean;
    liveAt: number;
  };
  const watching = new Map<string, Watched>();
  /** Per routine: whether its provider reports usage while a run goes (so a cap can stop that run) or only when a turn ends. */
  const reporting = new Map<string, "reported" | "none">();
  /** Per bot: when one of its runs last stalled. */
  const stalls = new Map<string, number>();
  const interrupted = new Set<string>();

  /** The ledger's turns, plus the running turns T3 reports that the ledger doesn't have yet. */
  async function entriesNow(): Promise<SpendEntry[]> {
    const ledger = await deps.ledger.entries();
    const entries = ledger.map(spendEntry);
    if (![...watching.values()].some((run) => run.turns.length)) return entries;
    const known = new Set(ledger.map((entry) => entry.key));
    const { day } = await today();
    for (const [threadId, run] of watching)
      for (const turn of run.turns) {
        if (known.has(turn.key)) continue;
        entries.push({
          bot: run.owner,
          day,
          model: turn.model,
          tokens: turn.tokens,
          thread: threadId,
          ...(run.task ? { task: run.task } : {}),
          ...(run.runId ? { run: run.runId } : {}),
        });
      }
    return entries;
  }
  let lastTasks: GuardTask[] = [];

  /** What T3 answered, and whether it answered at all: a failed read keeps the last list, which is empty after a restart. */
  type TaskRead = { tasks: GuardTask[]; ok: boolean };
  /** Since when T3 has answered with no routines at all, with no routine and no failure in between. */
  let emptySince: number | null = null;
  async function readTasks(): Promise<TaskRead> {
    try {
      lastTasks = await deps.tasks();
      if (lastTasks.length) emptySince = null;
      else emptySince ??= now();
      return { tasks: lastTasks, ok: true };
    } catch (error) {
      emptySince = null;
      log(`spend: couldn't read T3's routines: ${(error as Error).message}`);
      return { tasks: lastTasks, ok: false };
    }
  }
  /**
   * An answer the guard may act on. A list with routines is. An empty one is also what T3 sends while it starts, so one
   * proves nothing is gone; but T3 that keeps saying it has none for two minutes has none (the person deleted them all).
   */
  const trusted = (read: TaskRead) =>
    read.ok && (read.tasks.length > 0 || (emptySince !== null && now() - emptySince >= EMPTY_TRUSTED_MS));

  // ---- Carrying a cap's effects out ----

  /** The bot's routines that are on now: what a pause must switch off. */
  async function enabledTasksOf(scope: CapScope, tasks: readonly GuardTask[]): Promise<string[]> {
    const ids = scope.kind === "routine" ? [scope.task] : await deps.tasksOfBot(scope.bot, tasks);
    return tasks.filter((task) => ids.includes(task.id) && task.enabled).map((task) => task.id);
  }

  /** Writes the ids down before asking T3, so a crash between the two never loses a routine this cap switched off. */
  async function switchOff(record: CapRecord, ids: readonly string[]) {
    if (!ids.length) return;
    record.disabledTasks = [...new Set([...(record.disabledTasks ?? []), ...ids])];
    await save();
    for (const id of ids) {
      try {
        await deps.t3.setTaskEnabled(id, false);
      } catch (error) {
        // It stays listed and on in T3; `reconcile` switches it off on the next pass.
        log(`spend: couldn't switch off a routine: ${(error as Error).message}`);
      }
    }
  }

  async function holdWork(key: string, scope: CapScope, record: CapRecord) {
    const read = await readTasks();
    // The run that is going is stopped first: switching its routine off in T3 doesn't stop it, and a routine that
    // T3 will not switch off must not leave its run spending. What starts later is stopped by `observe`.
    for (const [threadId, run] of watching) {
      try {
        if (await heldBy(threadId, run)) await interruptRun(threadId, run.runId);
      } catch (error) {
        log(`spend: couldn't stop a run: ${(error as Error).message}`);
      }
    }
    const off = await enabledTasksOf(scope, read.tasks);
    await switchOff(record, off);
    log(`spend: held ${key}${off.length ? ` (switched off ${off.length} routine${off.length === 1 ? "" : "s"})` : ""}`);
  }

  async function releaseWork(key: string, record: CapRecord) {
    const ids = record.disabledTasks ?? [];
    if (!ids.length) return;
    const read = await readTasks();
    // Without an answer from T3 nothing is known about these routines: keep every id, and `reconcile` tries again.
    if (!trusted(read)) {
      log(`spend: couldn't read T3's routines, so ${key} keeps ${ids.length} to switch on`);
      return;
    }
    // Only the routines this cap switched off, and only while they are still off: one the person switched on, or
    // deleted (T3 answered and it isn't there), is theirs. A failed switch stays in the list.
    const left: string[] = [];
    for (const id of ids) {
      const task = read.tasks.find((entry) => entry.id === id);
      if (!task || task.enabled) continue;
      try {
        await deps.t3.setTaskEnabled(id, true);
      } catch {
        left.push(id);
      }
    }
    if (left.length) record.disabledTasks = left;
    else delete record.disabledTasks;
    log(`spend: released ${key}`);
  }

  async function interruptRun(threadId: string, runId: string | null) {
    if (!runId || interrupted.has(runId)) return;
    interrupted.add(runId);
    if (interrupted.size > 500) interrupted.delete(interrupted.values().next().value!);
    try {
      await deps.t3.interrupt(threadId, runId);
    } catch (error) {
      interrupted.delete(runId);
      log(`spend: couldn't interrupt a run: ${(error as Error).message}`);
    }
  }

  /**
   * Whether a cap stands in the way of work now: it is paused, and the pause is not from a month that has ended. The
   * first judge of the new month lifts that one; until it does (a minute, at most) it holds nothing.
   */
  async function holds(scope: CapScope, record: CapRecord | undefined): Promise<boolean> {
    if (!record || record.removed || record.state.phase !== "paused") return false;
    if (scope.kind === "bot" && record.state.cause.kind === "budget")
      return record.period === monthKey((await today()).day);
    return true;
  }

  /**
   * Whether a paused cap holds this run: its bot's cap, the cap of the routine whose message started it (a routine in
   * `new_thread` mode has no thread of its own to match), or the cap of the routine bound to its thread.
   */
  async function heldBy(threadId: string, run: { owner: string; task: string | null }): Promise<boolean> {
    const s = await load();
    if (await holds({ kind: "bot", bot: run.owner }, s.caps[`bot:${run.owner}`])) return true;
    if (run.task && (await holds({ kind: "routine", task: run.task }, s.caps[`routine:${run.task}`]))) return true;
    for (const task of lastTasks)
      if (task.threadId === threadId && (await holds({ kind: "routine", task: task.id }, s.caps[`routine:${task.id}`])))
        return true;
    return false;
  }

  async function carryOut(key: string, scope: CapScope, record: CapRecord, effects: CapEffect[]) {
    for (const effect of effects) {
      // Each step on its own: whatever T3 refuses, the state is saved and the person is told. `reconcile` finishes the rest.
      try {
        if (effect.type === "pause") await holdWork(key, scope, record);
        else if (effect.type === "resume") await releaseWork(key, record);
      } catch (error) {
        log(`spend: ${effect.type} for ${key} didn't finish: ${(error as Error).message}`);
      }
      try {
        await save();
      } catch (error) {
        log(`spend: couldn't save ${key}: ${(error as Error).message}`);
      }
      try {
        if (effect.type === "warn") await deps.notify({ kind: "warned", key, reason: effect.reason });
        else if (effect.type === "pause")
          await deps.notify({ kind: "paused", key, cause: effect.cause, reason: effect.reason });
        else await deps.notify({ kind: "resumed", key });
      } catch (error) {
        log(`spend: couldn't tell about ${effect.type} for ${key}: ${(error as Error).message}`);
      }
    }
  }

  // ---- Judging a cap ----

  async function step(key: string, event: (period: string) => CapEvent) {
    const s = await load();
    const record = standing(s.caps[key]);
    const scope = parseCapKey(key);
    if (!record || !scope) return;
    const planned = event(record.period);
    const next = stepCap(
      record,
      planned.type === "spend" || planned.type === "continue"
        ? { ...planned, thresholds: await thresholds() }
        : planned,
    );
    s.caps[key] = next.record;
    await save();
    await carryOut(key, scope, next.record, next.effects);
  }

  const judge = (key: string) => serial(() => judgeLocked(key));

  async function judgeAll() {
    const { caps } = await load();
    for (const key of Object.keys(caps)) if (standing(caps[key])) await judge(key);
  }

  /** Asks T3 what a run has used so far, who started it and whether it moved. A failed look leaves what was known. */
  async function probeRun(threadId: string, run: Watched) {
    if (!deps.live || !run.runId) return;
    let seen: LiveRun | null;
    try {
      seen = await deps.live(threadId, run.runId);
    } catch (error) {
      log(`spend: couldn't look at a run: ${(error as Error).message}`);
      return;
    }
    if (!seen) return;
    run.task = seen.task ?? run.task;
    run.turns = seen.turns;
    run.background = seen.pendingBackground;
    // Tokens used so far is progress even when T3 writes nothing to the thread for a long while.
    if (run.mark !== null && seen.mark !== run.mark) run.lastProgressAt = now();
    run.mark = seen.mark;
    if (run.task && seen.reported !== null) reporting.set(run.task, seen.reported ? "reported" : "none");
  }

  /** Reads what a thread's finished and running turns cost, then judges every cap that thread's turns count toward. */
  async function settle(threadId: string, owner: string) {
    await deps.refresh(threadId, owner).catch((error) => log(`spend: usage read failed: ${(error as Error).message}`));
    const run = watching.get(threadId);
    // After the refresh, never before: a turn that finished in between is in the ledger and must not also be counted live.
    if (run) await probeRun(threadId, run);
    const s = await load();
    const keys = new Set<string>([`bot:${owner}`]);
    if (run?.task) keys.add(`routine:${run.task}`);
    for (const entry of await deps.ledger.entries())
      if (entry.thread === threadId && entry.task) keys.add(`routine:${entry.task}`);
    for (const key of keys) if (standing(s.caps[key])) await judge(key);
  }

  // ---- Watching the shell ----

  const settling = new Map<string, ReturnType<typeof setTimeout>>();
  const settleSoon = (threadId: string, owner: string) => {
    if (settling.has(threadId)) return;
    const timer = setTimeout(() => {
      settling.delete(threadId);
      void settle(threadId, owner).catch((error) => log(`spend: ${(error as Error).message}`));
    }, deps.settleDelayMs ?? SETTLE_DELAY_MS);
    timer.unref?.();
    settling.set(threadId, timer);
  };

  async function observe(thread: GuardThread) {
    if (thread.archivedAt) {
      watching.delete(thread.id);
      return;
    }
    const known = watching.get(thread.id);
    const status = thread.activityRunStatus ?? thread.status;
    if (!ACTIVE.has(status)) {
      if (known) {
        watching.delete(thread.id);
        settleSoon(thread.id, known.owner);
      }
      return;
    }
    const s = await load();
    // With no cap there is nothing to enforce: no owner lookup and no look at T3, so a person who never sets one pays nothing.
    if (!Object.values(s.caps).some(standing)) {
      watching.delete(thread.id);
      return;
    }
    const owner = known?.owner ?? (await deps.ownerOf(thread));
    if (!owner) return;
    const runId = thread.activeRunId ?? thread.latestRunId ?? null;
    const at = now();
    const same = known !== undefined && known.runId === runId;
    const run: Watched = {
      owner,
      runId,
      startedAt: same ? known.startedAt : at,
      lastProgressAt: at,
      waiting: status === "queued" || thread.blockedOnThreadWait === true,
      task: same ? known.task : null,
      turns: same ? known.turns : [],
      mark: same ? known.mark : null,
      background: same ? known.background : false,
      liveAt: same ? known.liveAt : 0,
    };
    watching.set(thread.id, run);
    // A new run says which routine started it, so a routine's cap holds it even when the routine has no thread of its own.
    if (!same) await probeRun(thread.id, run);
    if (await heldBy(thread.id, run)) {
      await interruptRun(thread.id, runId);
      return;
    }
    // A run that is still going spends while it runs: look again now and then, not on every item it writes.
    const wanted = standing(s.caps[`bot:${owner}`]) || (run.task && standing(s.caps[`routine:${run.task}`]));
    if (wanted && at - run.liveAt >= liveEvery) {
      run.liveAt = at;
      settleSoon(thread.id, owner);
    }
  }

  function noticeShell(event: ShellEvent) {
    if (event.kind === "thread.removed" && event.threadId) {
      watching.delete(event.threadId);
      return;
    }
    const changed = event.kind === "snapshot" ? (event.snapshot?.threads ?? []) : event.thread ? [event.thread] : [];
    if (event.kind === "snapshot") {
      const live = new Set(changed.map((thread) => thread.id));
      for (const id of watching.keys()) if (!live.has(id)) watching.delete(id);
    }
    for (const thread of changed) {
      if (typeof thread?.id === "string")
        void observe(thread).catch((error) => log(`spend: ${(error as Error).message}`));
    }
  }

  /**
   * Looks at every active run for the two anomalies. Called every minute. A run that waits its turn, waits on another
   * thread or on background work T3 tracks is not stuck, and tokens used so far count as progress. The first stalled run
   * in an hour is stopped and nothing else; a second one pauses the bot.
   */
  const watchAnomalies = async () => {
    // First look at each capped run: what it has used so far, and whether it moved. This talks to T3, so it stays outside the lock.
    const s0 = await load();
    for (const [threadId, run] of watching) {
      const capped = standing(s0.caps[`bot:${run.owner}`]) || (run.task && standing(s0.caps[`routine:${run.task}`]));
      if (capped) await settle(threadId, run.owner).catch((error) => log(`spend: ${(error as Error).message}`));
    }
    return serial(async () => {
      const s = await load();
      const limits = { ...DEFAULT_ANOMALY_LIMITS, stallMs: s.stallMinutes * 60_000 };
      const entries = await entriesNow();
      for (const [threadId, run] of watching) {
        const key = `bot:${run.owner}`;
        const record = standing(s.caps[key]);
        if (!record || record.state.phase === "paused") continue;
        if (run.waiting || run.background) {
          run.lastProgressAt = now();
          continue;
        }
        const turns = run.runId ? entries.filter((entry) => entry.run === run.runId) : [];
        const why = detectAnomaly(
          {
            now: now(),
            startedAt: run.startedAt,
            lastProgressAt: run.lastProgressAt,
            inputTokens: turns.reduce((sum, e) => sum + e.tokens.input + e.tokens.cached + e.tokens.cacheWrite, 0),
            outputTokens: turns.reduce((sum, e) => sum + e.tokens.output, 0),
          },
          limits,
        );
        if (!why) continue;
        if (why === "stalled" && run.runId) {
          if (interrupted.has(run.runId)) continue;
          const last = stalls.get(run.owner);
          stalls.set(run.owner, now());
          if (last === undefined || now() - last > STALL_WINDOW_MS) {
            // A long task that went quiet may be fine: stop that run, and tell the person, without pausing the bot.
            await interruptRun(threadId, run.runId);
            await deps
              .notify({ kind: "stopped", key, reason: `No progress for ${s.stallMinutes} minutes` })
              .catch((error) => log(`spend: ${(error as Error).message}`));
            continue;
          }
        }
        await step(key, () => ({ type: "anomaly", why, at: new Date(now()).toISOString() }));
        await interruptRun(threadId, run.runId);
      }
    });
  };

  // ---- The state T3's scheduler must match ----

  /**
   * Makes T3's routines agree with the caps. A paused cap's routines must be off in T3, including one the person
   * switched on or created since; a cap that is not paused has nothing left to hold, and switches on again what it
   * still lists. A removed cap that has switched everything on goes. Safe to run any time.
   */
  const reconcile = () =>
    serial(async () => {
      const s = await load();
      // No cap and nothing left to switch on: there is nothing to make T3 agree with, so T3 is not asked.
      if (!Object.keys(s.caps).length) return;
      const read = await readTasks();
      // A cap whose period moved on (a month ended, a routine ran again) is judged now, not at the next finished turn:
      // nothing may finish while a bot is paused, so nothing else would ever lift it.
      const { day } = await today();
      const entries = await entriesNow();
      const prices = await deps.prices().catch(() => EMPTY_PRICES);
      for (const [key, record] of Object.entries(s.caps)) {
        const scope = parseCapKey(key);
        if (!scope || !standing(record)) continue;
        const { period } = capSpend(scope, entries, prices, day, record);
        if (period !== record.period && period !== "none") await judgeLocked(key);
      }
      let changed = false;
      for (const [key, record] of Object.entries(s.caps)) {
        const scope = parseCapKey(key);
        if (!scope) continue;
        if (standing(record) && record.state.phase === "paused") {
          // Nothing is known about T3's routines when it didn't answer.
          if (!read.ok) continue;
          const off = await enabledTasksOf(scope, read.tasks);
          if (off.length) {
            await switchOff(record, off);
            changed = true;
          }
        } else if (record.disabledTasks?.length) {
          const before = record.disabledTasks.length;
          await releaseWork(key, record);
          changed ||= (record.disabledTasks?.length ?? 0) !== before;
        }
        if (record.removed && !record.disabledTasks?.length) {
          delete s.caps[key];
          changed = true;
        }
      }
      if (changed) await save();
    });

  /**
   * Whether a spend cap holds this routine now. Only that: a routine that is simply switched off is T3's to judge, as it
   * was before caps. The webhook route asks this before it runs one. Most calls answer from what the guard holds; T3's
   * list of routines is read only for a routine it has never heard of while a bot's cap is paused.
   */
  async function mayRun(taskId: string): Promise<{ ok: true } | { ok: false; why: "paused" }> {
    const s = await load();
    for (const [key, record] of Object.entries(s.caps)) {
      const scope = parseCapKey(key);
      if (!scope || !(await holds(scope, record))) continue;
      // A routine a paused cap covers is held even if it is new, or the person switched it on a moment ago.
      if ((scope.kind === "routine" && scope.task === taskId) || record.disabledTasks?.includes(taskId))
        return { ok: false, why: "paused" };
      if (scope.kind === "routine") continue;
      const tasks = lastTasks.some((task) => task.id === taskId) ? lastTasks : (await readTasks()).tasks;
      if ((await deps.tasksOfBot(scope.bot, tasks)).includes(taskId)) return { ok: false, why: "paused" };
    }
    return { ok: true };
  }

  return {
    noticeShell,
    watchAnomalies,
    reconcile,
    mayRun,
    judgeAll,
    settle,
    /**
     * The caps and spend the app shows. The usage ledger is brought up to date for a person who has a cap, or when a screen
     * that shows money is open (`fresh`); the app's background watch of what is paused asks for neither.
     */
    async view({ fresh = false }: { fresh?: boolean } = {}): Promise<SpendView> {
      const s = await load();
      // The app's background watch (no cap, no money on screen) is answered from what the guard holds: T3 is asked
      // for no prices and no ledger pass, since nothing it reads is shown in dollars.
      const priced = fresh || Object.values(s.caps).some(standing);
      if (priced) await deps.beforeView?.().catch((error) => log(`spend: ${(error as Error).message}`));
      const { day, zone } = await today();
      const view = buildSpendView({
        entries: await entriesNow(),
        prices: priced ? await deps.prices().catch(() => EMPTY_PRICES) : EMPTY_PRICES,
        today: day,
        zone,
        caps: s.caps,
        stallMinutes: s.stallMinutes,
        live: Object.fromEntries(reporting),
      });
      // How the person counts money: a failed read leaves the view in dollars, as it was before they could choose.
      const display = await deps.display?.().catch(() => null);
      return display ? { ...view, display } : view;
    },
    /** Sets, changes or removes (`null`) a cap. */
    setCap: (scope: CapScope, limitUsd: number | null) =>
      serial(async () => {
        const s = await load();
        const key = capKey(scope);
        if (limitUsd !== null && !(Number.isFinite(limitUsd) && limitUsd > 0 && limitUsd <= MAX_LIMIT_USD)) {
          throw Object.assign(new Error("The limit must be a number of dollars above 0."), { status: 400 });
        }
        const stored = s.caps[key];
        const record = standing(stored);
        if (limitUsd === null) {
          if (!record) return;
          const lifting: CapEffect[] = record.state.phase === "paused" ? [{ type: "resume" }] : [];
          await carryOut(key, scope, record, lifting);
          // A cap that is not paused can still list routines it switched off (a failed switch, or "Continue anyway"
          // while T3 was away): they come back too.
          if (!lifting.length) await releaseWork(key, record);
          // The routines that are still off keep their record, holding nothing, until the reconcile has switched them on.
          if (record.disabledTasks?.length) s.caps[key] = { ...record, state: { phase: "ok" }, removed: true };
          else delete s.caps[key];
          await save();
          return;
        }
        if (!record) {
          const { day } = await today();
          const period = scope.kind === "bot" ? monthKey(day) : "none";
          // A routine's cap counts the runs after the last one that has finished: no limit existed for that one.
          const after = scope.kind === "routine" ? lastRunOf(scope.task, await entriesNow()) : undefined;
          s.caps[key] = {
            ...newCapRecord(limitUsd, period),
            ...(after ? { after } : {}),
            // A removed cap's list of routines still to switch on belongs to whatever cap comes next.
            ...(stored?.disabledTasks?.length ? { disabledTasks: stored.disabledTasks } : {}),
          };
          await save();
        } else if (record.limitUsd !== limitUsd) {
          // The new limit is judged against what was spent before anything is lifted, so a limit that is still too
          // low neither switches routines on and off nor says the bot is running again.
          const { day } = await today();
          const prices = await deps.prices().catch(() => EMPTY_PRICES);
          const { spend } = capSpend(scope, await entriesNow(), prices, day, record);
          // A budget pause can't be checked against a spend T3 couldn't price: it would count as $0 and look cleared.
          if (record.state.phase === "paused" && record.state.cause.kind === "budget") needPrices(prices, spend);
          const next = stepCap(record, {
            type: "limit-changed",
            limitUsd,
            spentUsd: spend.usd,
            at: new Date(now()).toISOString(),
            thresholds: await thresholds(),
          });
          s.caps[key] = next.record;
          await save();
          await carryOut(key, scope, next.record, next.effects);
        }
        await judgeLocked(key);
      }),
    /** The person has seen this period's 80% warning (Needs you's "Dismiss"): the item goes, the cap is unchanged. */
    markSeen: (key: string) =>
      serial(async () => {
        if (!standing((await load()).caps[key])) throw Object.assign(new Error("No cap there."), { status: 404 });
        await step(key, () => ({ type: "seen", at: new Date(now()).toISOString() }));
      }),
    /** "Continue anyway". */
    continueAnyway: (key: string) =>
      serial(async () => {
        const record = standing((await load()).caps[key]);
        const scope = parseCapKey(key);
        if (!record || !scope) throw Object.assign(new Error("No cap there."), { status: 404 });
        // Past an anomaly the budget is judged by what was really spent before anything is switched on: over the limit,
        // the bot goes from one pause to the other, and the routines are not switched on and off in between.
        const { day } = await today();
        const prices = await deps.prices().catch(() => EMPTY_PRICES);
        const { spend } = capSpend(scope, await entriesNow(), prices, day, record);
        // Past an anomaly the budget is judged by the spend, which needs T3's prices.
        if (record.state.phase === "paused" && record.state.cause.kind === "anomaly" && !record.state.pastBudgetAt)
          needPrices(prices, spend);
        await step(key, () => ({ type: "continue", at: new Date(now()).toISOString(), spentUsd: spend.usd }));
        await judgeLocked(key);
      }),
    setStallMinutes: (minutes: number) =>
      serial(async () => {
        if (!Number.isFinite(minutes) || minutes < 1 || minutes > 24 * 60) {
          throw Object.assign(new Error("Minutes must be between 1 and 1440."), { status: 400 });
        }
        (await load()).stallMinutes = Math.round(minutes);
        await save();
      }),
  };

  /** `judge` for a caller already inside `serial`. */
  async function judgeLocked(key: string) {
    const s = await load();
    const scope = parseCapKey(key);
    if (!standing(s.caps[key]) || !scope) return;
    const { day } = await today();
    const record = s.caps[key]!;
    const prices = await deps.prices().catch(() => EMPTY_PRICES);
    const { period, spend } = capSpend(scope, await entriesNow(), prices, day, record);
    if (scope.kind === "routine" && period === "none") return;
    await step(key, () => ({ type: "spend", spentUsd: spend.usd, period, at: new Date(now()).toISOString() }));
  }
}

export type SpendGuard = ReturnType<typeof createSpendGuard>;

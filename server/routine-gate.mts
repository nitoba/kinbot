// (#296) "Only call the AI when there's something new". A routine can carry a check its bot wrote when it made or changed the
// routine: a small script (routine-check-run.mts runs it inside the bot's isolation) that says whether anything is new. T3 stays
// the scheduler and knows nothing of it. A minute and a half before the run's time the gateway runs the check; when it finds
// nothing new, the gateway holds that one run: it notes the hold on disk, turns the routine off in T3 (`setEnabled`), and a little
// after the time passed turns it on again, which makes T3 count from the next time (T3 recomputes `nextRunAt` from now and writes
// no "missed" for it). No model runs and nobody is told; the history says "Nothing new, without spending the plan". A check that
// fails, or answers too late, lets the run go ("ran anyway, so nothing is lost").
//
// A hold is written before the routine is turned off, so a gateway that stops in between turns it back on when it starts. The
// person sees a held routine as on: its switch and its next time come from here (`held`).
//
// (#299) The same file reads the awake journal for the history: why a run was missed ("the computer was off from 2:00 to 7:10"),
// why one ran late, and the Health notice when this computer usually sleeps at routine time.
import { promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { HealthCheck } from "../shared/health.mts";
import { offsetOf, type RunMeta } from "../shared/routine-run-state.mts";
import { spanAt, usualSleepHour, type AwakeJournal, type AwakeSpan } from "./awake-journal.mts";
import type { KeepAwake } from "./keep-awake.mts";
import { ownerLocale, tr } from "./owner-language.mts";
import type { CheckResult } from "./routine-check-run.mts";
import type { RoutineHistoryRow, RoutineTask } from "./routine-history.mts";
import { replaceFile } from "./safe-write.mts";

/** What a bot wrote for one routine, and whether the person has it on. */
export type RoutineCheck = { bot: string; says: string; script: string; on: boolean; at: string };
/** One check that ran: when, for which run, and what it found. The summary is the script's own line, never more. */
export type GateEntry = {
  taskId: string;
  slot: string;
  at: string;
  outcome: CheckResult["outcome"];
  summary?: string;
  error?: string;
};
type GateState = {
  version: 1;
  checks: Record<string, RoutineCheck>;
  /** Runs held now: the routine was turned off for that one time and is turned on again after it. */
  holds: Record<string, { slot: string }>;
  log: GateEntry[];
};
/** A bot, as far as the gate needs it: whose routine it is and where its folder is. */
export type GateOwner = { slug: string; dir: string };
type Rpc = { call(tag: string, payload: Record<string, unknown>): Promise<unknown> };

/** When the check runs: this long before the run's time. */
export const CHECK_LEAD_MS = 90_000;
/** A check that answers later than this before the time lets the run go: T3 may already be starting it. */
const LAST_CALL_MS = 8_000;
/** How long after the time the routine is turned on again. */
const RELEASE_AFTER_MS = 30_000;
const TASK_ID = /^[\w:%.-]{1,600}$/;
const SAYS_MAX = 240;
const SCRIPT_MAX = 8192;
const LOG_PER_TASK = 60;
const LOG_KEEP_MS = 35 * 86_400_000;
const WEEK_MS = 7 * 86_400_000;
/** A run this late, with a reason in the journal, ran late. */
const LATE_MS = 3 * 60_000;

const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
/** Schedules a check can hold: a time of day or an interval. A once routine would stay off; a webhook is news by itself. */
export const checkable = (task: Pick<RoutineTask, "schedule">) =>
  task.schedule?.type === "fixed_time" || task.schedule?.type === "interval";

/** The time a fixed-time run was due, at or before `at`, read on T3's clock (`zone`). */
export function slotBefore(timeOfDay: unknown, zone: string | null | undefined, at: number): number | null {
  const match = typeof timeOfDay === "string" ? /^(\d{1,2}):(\d{2})$/.exec(timeOfDay) : null;
  if (!match || !zone || !Number.isFinite(at)) return null;
  try {
    for (const back of [0, 1]) {
      const local = new Date(at + offsetOf(zone, at) - back * 86_400_000);
      const wall = Date.UTC(
        local.getUTCFullYear(),
        local.getUTCMonth(),
        local.getUTCDate(),
        Number(match[1]),
        Number(match[2]),
      );
      let instant = wall - offsetOf(zone, wall);
      instant = wall - offsetOf(zone, instant);
      if (instant <= at) return instant;
    }
  } catch {
    /* A zone this runtime doesn't know: no slot. */
  }
  return null;
}

const why = (span: AwakeSpan | null) => (span ? { kind: span.kind, from: span.from, to: span.to } : undefined);

export function createRoutineGate({
  file,
  rpc,
  owner,
  run,
  journal,
  keepAwake,
  now = () => Date.now(),
  tickMs = 15_000,
  onChange = () => {},
  log = () => {},
}: {
  file: string;
  rpc: () => Promise<Rpc>;
  /** The bot a routine belongs to, with its folder; null when it is nobody's. */
  owner: (task: RoutineTask) => Promise<GateOwner | null>;
  run: (input: { script: string; botDir: string; env: Record<string, string> }) => Promise<CheckResult>;
  journal: AwakeJournal;
  keepAwake: KeepAwake;
  now?: () => number;
  tickMs?: number;
  /** Something the routines page shows changed. */
  onChange?: () => void;
  log?: (line: string) => void;
}) {
  let state: GateState = { version: 1, checks: {}, holds: {}, log: [] };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<GateState>;
    if (parsed?.version !== 1) throw new Error("Invalid routine checks file");
    state = {
      version: 1,
      checks: parsed.checks && typeof parsed.checks === "object" ? parsed.checks : {},
      holds: parsed.holds && typeof parsed.holds === "object" ? parsed.holds : {},
      log: Array.isArray(parsed.log) ? parsed.log : [],
    };
  } catch (error) {
    // A damaged file keeps nothing held: no routine stays off because of it. Its checks are lost, the routines run as before.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      log(`routine checks: couldn't read (${(error as Error).message})`);
  }
  let tasks: RoutineTask[] = [];
  let zone: string | null = null;
  const tried = new Set<string>();
  const running = new Set<string>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let writes: Promise<void> = Promise.resolve();

  const save = () => {
    const cutoff = now() - LOG_KEEP_MS;
    const counts = new Map<string, number>();
    state.log = state.log
      .filter((entry) => Date.parse(entry.at) >= cutoff)
      .toSorted((a, b) => b.at.localeCompare(a.at))
      .filter((entry) => {
        const n = (counts.get(entry.taskId) ?? 0) + 1;
        counts.set(entry.taskId, n);
        return n <= LOG_PER_TASK;
      });
    const snapshot = `${JSON.stringify(state, null, 2)}\n`;
    writes = writes
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await replaceFile(file, snapshot, 0o600);
      });
    return writes;
  };
  const record = async (entry: GateEntry) => {
    state.log = [entry, ...state.log.filter((old) => !(old.taskId === entry.taskId && old.slot === entry.slot))];
    await save();
    onChange();
  };

  const setEnabled = async (id: string, enabled: boolean) =>
    (await rpc()).call("scheduledTasks.setEnabled", { id, enabled });

  async function check(task: RoutineTask, routine: RoutineCheck, slot: number) {
    const slotIso = new Date(slot).toISOString();
    const base = { taskId: task.id, slot: slotIso };
    running.add(task.id);
    try {
      const mine = await owner(task).catch(() => null);
      // A routine moved to another bot doesn't run the first bot's script.
      if (!mine || mine.slug !== routine.bot) {
        await record({ ...base, at: new Date(now()).toISOString(), outcome: "failed", error: "not the bot's" });
        return;
      }
      const result = await run({
        script: routine.script,
        botDir: mine.dir,
        env: { KINBOT_ROUTINE: task.id, KINBOT_SINCE: task.lastRunAt ?? "" },
      });
      const at = new Date(now()).toISOString();
      if (result.outcome !== "nothing-new") return void (await record({ ...base, at, ...result }));
      if (now() > slot - LAST_CALL_MS) {
        await record({ ...base, at, outcome: "failed", error: "too slow" });
        return;
      }
      // The hold is on disk before the routine is off: a gateway that stops now turns it on again when it starts.
      state.holds[task.id] = { slot: slotIso };
      await save();
      try {
        await setEnabled(task.id, false);
      } catch (error) {
        delete state.holds[task.id];
        await record({ ...base, at, outcome: "failed", error: `couldn't hold: ${(error as Error).message}` });
        return;
      }
      log(`routine check: ${task.id} had nothing new; its run at ${slotIso} is held`);
      await record({ ...base, at, ...result });
    } finally {
      running.delete(task.id);
    }
  }

  const releasing = new Set<string>();
  async function release(taskId: string) {
    if (releasing.has(taskId)) return;
    const task = tasks.find((entry) => entry.id === taskId);
    releasing.add(taskId);
    try {
      // Gone from T3's list (deleted while held): nothing to turn on.
      if (!task && tasks.length) {
        delete state.holds[taskId];
        await save();
        return;
      }
      // Turned on already (the person saved it, or it was never off): only the note goes.
      if (!task || task.enabled !== true) await setEnabled(taskId, true);
      delete state.holds[taskId];
      await save();
      onChange();
    } catch (error) {
      log(`routine check: couldn't turn ${taskId} on again yet (${(error as Error).message})`);
    } finally {
      releasing.delete(taskId);
    }
  }

  const tick = () => {
    const at = now();
    for (const [taskId, hold] of Object.entries(state.holds))
      if (at >= Date.parse(hold.slot) + RELEASE_AFTER_MS || !Number.isFinite(Date.parse(hold.slot)))
        void release(taskId);
    for (const task of tasks) {
      const routine = state.checks[task.id];
      if (!routine?.on || task.enabled !== true || task.blockedByPolicy || !checkable(task)) continue;
      if (state.holds[task.id] || running.has(task.id)) continue;
      const slot = Date.parse(task.nextRunAt ?? "");
      if (!Number.isFinite(slot) || at < slot - CHECK_LEAD_MS || at > slot - LAST_CALL_MS * 2) continue;
      const key = `${task.id}|${slot}`;
      if (tried.has(key)) continue;
      tried.add(key);
      void check(task, routine, slot).catch((error) =>
        log(`routine check: ${task.id} failed to run (${(error as Error).message})`),
      );
    }
  };

  /** The checks of one task in the last week: how many ran and how many found nothing new. */
  const week = (taskId: string) => {
    const since = now() - WEEK_MS;
    const recent = state.log.filter((entry) => entry.taskId === taskId && Date.parse(entry.slot) >= since);
    return { checked: recent.length, quiet: recent.filter((entry) => entry.outcome === "nothing-new").length };
  };

  return {
    /** Every snapshot of T3's tasks (the routine history's stream), with the zone T3 runs them in. */
    noticeTasks(next: RoutineTask[], timeZone?: string | null) {
      tasks = next;
      if (timeZone) zone = timeZone;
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
    },
    /** The routines whose check is running now. */
    checking: () => [...running],
    /** The task ids held now, with the time each was held for. */
    held: () => Object.fromEntries(Object.entries(state.holds).map(([id, hold]) => [id, hold.slot])),
    /** The bot's side: write, read or remove a routine's check (`routine_check_*`). */
    async setCheck(taskId: string, bot: string, says: unknown, script: unknown): Promise<RoutineCheck> {
      if (!TASK_ID.test(taskId)) throw fail("invalid routine id");
      if (typeof says !== "string" || !says.trim() || says.length > SAYS_MAX)
        throw fail(`"says" must be one sentence of at most ${SAYS_MAX} characters`);
      if (typeof script !== "string" || !script.trim() || Buffer.byteLength(script) > SCRIPT_MAX)
        throw fail(`"script" must be a shell script of at most ${SCRIPT_MAX} bytes`);
      const previous = state.checks[taskId];
      state.checks[taskId] = {
        bot,
        says: says.replace(/\s+/gu, " ").trim(),
        script,
        // A bot's new check is on; a change keeps what the person chose.
        on: previous?.bot === bot ? previous.on : true,
        at: new Date(now()).toISOString(),
      };
      await save();
      onChange();
      return state.checks[taskId];
    },
    check: (taskId: string): RoutineCheck | null => state.checks[taskId] ?? null,
    async clearCheck(taskId: string) {
      delete state.checks[taskId];
      await save();
      onChange();
    },
    /** The person's switch. A check turned off holds nothing from then on. */
    async setOn(taskId: string, on: boolean) {
      const routine = state.checks[taskId];
      if (!routine) throw fail("This routine has no check", 404);
      routine.on = on;
      await save();
      onChange();
      return routine;
    },
    /** The rows a check adds to a routine's history: each run it held. */
    rows(taskId: string): RoutineHistoryRow[] {
      return state.log
        .filter((entry) => entry.taskId === taskId && entry.outcome === "nothing-new")
        .map((entry) => ({
          id: `check:${taskId}:${entry.slot}`,
          taskId,
          at: entry.slot,
          status: "nothing_new",
          trigger: "scheduled",
          threadId: null,
          runId: null,
          source: "check",
          ...(entry.summary ? { meta: { summary: entry.summary } } : {}),
        }));
    },
    /**
     * What the history adds to a row: why a missed run was missed and why a run ran late (the journal), and what the check
     * said before a run it let go.
     */
    annotate(row: RoutineHistoryRow, task: RoutineTask | undefined): RoutineHistoryRow {
      const spans = journal.spans();
      if (row.status === "missed") {
        const found = why(spanAt(spans, Date.parse(row.at)));
        return found ? { ...row, meta: { ...row.meta, why: found } } : row;
      }
      if (row.source !== "execution" || row.trigger !== "scheduled") return row;
      const dispatched = Date.parse(row.meta?.dispatchedAt ?? row.at);
      const extra: RunMeta = {};
      const entry = state.log.find(
        (candidate) =>
          candidate.taskId === row.taskId &&
          candidate.outcome !== "nothing-new" &&
          Math.abs(Date.parse(candidate.slot) - dispatched) <= 10 * 60_000,
      );
      if (entry)
        extra.check = {
          outcome: entry.outcome,
          ...(entry.summary ? { summary: entry.summary } : {}),
        } as RunMeta["check"];
      if (task?.schedule?.type === "fixed_time") {
        const slot = slotBefore(task.schedule.timeOfDay, zone, dispatched);
        const span = slot !== null && dispatched - slot >= LATE_MS ? spanAt(spans, slot) : null;
        if (span && slot !== null) extra.late = { slot: new Date(slot).toISOString(), why: why(span)! };
      }
      return Object.keys(extra).length ? { ...row, meta: { ...row.meta, ...extra } } : row;
    },
    /** The Health notice (#299): this computer usually sleeps when routines are due, and runs were missed for it. */
    sleepChecks(missed: readonly RoutineHistoryRow[], timeZone?: string): HealthCheck[] {
      const at = now();
      const awake = keepAwake.status();
      const base = { id: "routine-sleep", group: "kinbot" as const };
      if (awake.on && awake.error)
        return [
          {
            ...base,
            title: tr("gate.health.refusedTitle"),
            state: "warn",
            message: tr("gate.health.refused"),
            detail: awake.error,
            action: { id: "open-keep-awake", label: tr("gate.health.adjust") },
          },
        ];
      if (awake.on || !awake.supported) return [];
      const spans = journal.spans();
      const skipped = missed.filter((row) => {
        const slot = Date.parse(row.at);
        if (at - slot > WEEK_MS) return false;
        const span = spanAt(spans, slot);
        return span?.kind === "asleep" || span?.kind === "off";
      });
      // The hour on T3's clock, the one routines run on; the owner's setting until T3 said it.
      const hour = usualSleepHour(spans, at, zone ?? timeZone);
      if (skipped.length < 2 || hour === null) return [];
      const routines = new Set(skipped.map((row) => row.taskId)).size;
      return [
        {
          ...base,
          title: tr("gate.health.title", {
            // The glossary's clock: 2:00 in Portuguese, 2 AM in English.
            hour: ownerLocale() === "pt-BR" ? `${hour}:00` : `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`,
          }),
          state: "warn",
          message: tr("gate.health.message", { count: routines }),
          action: { id: "open-keep-awake", label: tr("gate.health.adjust") },
        },
      ];
    },
    /** `GET /api/routine-checks`, `PUT /api/routine-checks/<id>` and `PUT /api/keep-awake`; behind the gateway's session. */
    async handle(
      req: IncomingMessage,
      res: ServerResponse,
      url: URL,
      readBody: (req: IncomingMessage, limit?: number) => Promise<unknown>,
    ) {
      const p = url.pathname;
      if (p !== "/api/routine-checks" && !p.startsWith("/api/routine-checks/") && p !== "/api/keep-awake") return false;
      res.setHeader("content-type", "application/json");
      res.setHeader("cache-control", "no-store");
      const send = (status: number, body: unknown) => {
        res.writeHead(status);
        res.end(JSON.stringify(body));
        return true;
      };
      try {
        if (p === "/api/routine-checks" && req.method === "GET")
          return send(200, {
            tasks: Object.fromEntries(
              Object.entries(state.checks).map(([id, routine]) => [id, { ...routine, week: week(id) }]),
            ),
            held: Object.fromEntries(Object.entries(state.holds).map(([id, hold]) => [id, hold.slot])),
            awake: keepAwake.status(),
          });
        if (p === "/api/keep-awake" && req.method === "PUT") {
          const body = (await readBody(req, 1024)) as { on?: unknown } | null;
          if (typeof body?.on !== "boolean") return send(400, { error: "on must be true or false" });
          const status = await keepAwake.set(body.on);
          onChange();
          return send(200, { awake: status });
        }
        if (p.startsWith("/api/routine-checks/") && req.method === "PUT") {
          const taskId = decodeURIComponent(p.slice("/api/routine-checks/".length));
          if (!TASK_ID.test(taskId)) return send(400, { error: "invalid routine id" });
          const body = (await readBody(req, 1024)) as { on?: unknown } | null;
          if (typeof body?.on !== "boolean") return send(400, { error: "on must be true or false" });
          const routine = await this.setOn(taskId, body.on);
          return send(200, { task: { ...routine, week: week(taskId) } });
        }
        res.setHeader("allow", p === "/api/routine-checks" ? "GET" : "PUT");
        return send(405, { error: "Method not allowed" });
      } catch (error) {
        return send((error as { status?: number }).status ?? 400, { error: (error as Error).message });
      }
    },
  };
}

export type RoutineGate = ReturnType<typeof createRoutineGate>;

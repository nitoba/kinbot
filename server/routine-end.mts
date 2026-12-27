// A routine's end (section 54). T3 runs a routine for ever, so Kinbot keeps when it ends beside it, by T3's id, and switches it off in
// T3 when that comes.
//
// - Only the runs the clock (or an event) started count, and only those that worked, once each: their ids are kept, so a run read again,
//   after a restart too, is the same one. "Run now" doesn't count.
// - The routine goes off as its last run begins, not after it: the next could start meanwhile. If that one fails it isn't counted, and
//   the routine waits for a person.
// - While Kinbot is off T3 goes on: runs past the end may happen then. The routine is switched off as soon as Kinbot is back.
// - An ended routine is kept, off. It goes on again only by "more times" or "don't end", and only if nothing else holds it.
import type { IncomingMessage, ServerResponse } from "node:http";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  endOfDay,
  parseEndRule,
  type RoutineEndPhase,
  type RoutineEndRule,
  type RoutineEndView,
} from "../shared/routine-end.mts";
import { DamagedFile, firstRead, readObject, readOrLast } from "./first-read.mts";
import { replaceFile } from "./safe-write.mts";

/** One look at a run of a routine, however often it is read (`routine-history.mts`). */
export type SeenRun = {
  taskId: string;
  runId: string;
  /** When the scheduler let it go; a webhook's says only when it began. */
  at: string;
  trigger: "scheduled" | "webhook" | "manual" | "unknown";
  /** `completed` and `passed` worked. */
  status: string;
  over: boolean;
};
export type EndTask = {
  id: string;
  title?: string | null;
  enabled?: boolean;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  schedule?: { type?: string } | null;
};
type End = {
  rule: RoutineEndRule;
  notify: boolean;
  /** Runs let go before this belong to before it was set. */
  since: string;
  counted: string[];
  phase: RoutineEndPhase;
  /** When its last run was let go, while T3 hasn't said how it ended. */
  waits?: number;
  /** One of those that ran at the end worked. */
  worked?: true;
  /** "Run it again" was pressed on a last run that failed: that run by hand counts. */
  again?: number;
  endedAt?: string;
  title?: string;
};
type State = { version: 1; ends: Record<string, End> };

const ID = /^[\w:%.-]{1,600}$/;
const WORKED = new Set(["completed", "passed"]);
const CLOCK_MS = 2_000;
/** A last run T3 shows no trace of this long after it was let go isn't coming. */
const UNSEEN_MS = 10 * 60_000;
const FORGET_MS = 2 * 60_000;
const fail = (message: string, status: number) => Object.assign(new Error(message), { status });

const take = (saved: Partial<State> | null): State => {
  if (saved && (!saved.ends || typeof saved.ends !== "object")) throw new DamagedFile("not a file of routines' ends");
  return { version: 1, ends: saved?.ends ?? {} };
};
const countable = (end: End) => (end.rule.type === "times" ? end.rule.times - end.counted.length : Infinity);

const viewOf = ({ rule, counted, phase, notify, endedAt }: End, running = 0): RoutineEndView => ({
  rule,
  done: counted.length,
  ...(running ? { running } : {}),
  phase,
  notify,
  ...(endedAt ? { endedAt } : {}),
});

export function createRoutineEnds({
  file,
  zone,
  setEnabled,
  free,
  runTask,
  told,
  onChange = () => {},
  log = () => {},
  now = Date.now,
  tickMs = 20_000,
}: {
  file: string;
  /** The zone T3 runs the routines in; null until it said. */
  zone: () => string | null;
  setEnabled: (id: string, enabled: boolean) => Promise<unknown>;
  /** Whether nothing else holds it (its bot's pause, a spend limit, its author's access). */
  free: (id: string) => Promise<boolean>;
  runTask: (id: string) => Promise<unknown>;
  /** It ended, or its last run failed: a notice, once. */
  told: (task: { id: string; title: string }, end: RoutineEndView) => Promise<void>;
  onChange?: () => void;
  log?: (line: string) => void;
  now?: () => number;
  tickMs?: number;
}) {
  let state: State | null = null;
  /** After a start the runs under way are heard of only as T3 is read. */
  const born = now();
  const load = firstRead(
    () => state,
    async () => {
      // One that can't be read now throws, and nothing is saved over it. A damaged one never will be: it is put aside, and the copy
      // of the last save takes its place.
      const { value, again } = await readOrLast(file, take, (line) => log(`routine end: ${line}`));
      state = value;
      if (again) await save();
      return state;
    },
  );
  const copy = `${file}.last`;
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T,>(does: () => Promise<T>): Promise<T> => {
    const next = chain.then(does, does);
    chain = next.catch(() => {});
    return next;
  };
  const save = async () => {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const text = `${JSON.stringify(state, null, 2)}\n`;
    await replaceFile(file, text, 0o600);
    await replaceFile(copy, text, 0o600).catch(() => {});
    onChange();
  };

  let tasks: readonly EndTask[] = [];
  /** Runs of the clock's under way now, by routine: they may still count. */
  const going = new Map<string, Map<string, number>>();
  const missing = new Map<string, number>();
  const runningOf = (id: string) => going.get(id)?.size ?? 0;

  /** Whether no run may begin any more: the day passed, the next is past it, or those under way are the last. */
  function atEnd(end: End, task: EndTask): boolean {
    if (end.rule.type === "times") return countable(end) - runningOf(task.id) <= 0;
    const where = zone();
    if (!where) return false;
    const until = endOfDay(end.rule.day, where);
    const next = Date.parse(task.nextRunAt ?? "");
    return now() >= until || (task.enabled === true && next >= until);
  }

  async function tell(id: string, end: End, task: EndTask | undefined) {
    if (!end.notify) return;
    await told({ id, title: task?.title ?? end.title ?? "" }, viewOf(end)).catch((error: Error) =>
      log(`routine end: couldn't tell: ${error.message}`),
    );
  }

  async function finish(id: string, end: End, phase: "over" | "failed", task: EndTask | undefined) {
    end.phase = phase;
    delete end.waits;
    delete end.again;
    delete end.worked;
    if (phase === "over") end.endedAt = new Date(now()).toISOString();
    await save(); // before it is told, so it is told once
    await tell(id, end, task);
  }

  /** Brings one routine to where its end says it is. Safe to run any time. */
  async function look(id: string, end: End): Promise<void> {
    const task = tasks.find((one) => one.id === id);
    if (!task) return;
    if (task.title && task.title !== end.title) end.title = task.title;
    if (end.phase === "on" && atEnd(end, task)) {
      end.phase = "last"; // written down before T3 is asked
      const sent = Date.parse(task.lastRunAt ?? "");
      if (sent >= Date.parse(end.since) - CLOCK_MS) end.waits = sent;
      await save();
    }
    if (end.phase !== "on" && task.enabled) {
      try {
        await setEnabled(id, false);
      } catch (error) {
        log(`routine end: couldn't switch it off: ${(error as Error).message}`); // the next look tries again
      }
    }
    if (end.phase !== "last" || runningOf(id) || end.again) return;
    if (end.rule.type === "times" && countable(end) <= 0) return finish(id, end, "over", task);
    // The run that was let go last hasn't been seen yet: how it went decides.
    if (end.waits && now() - Math.max(end.waits, born) < UNSEEN_MS) return;
    // By day: whatever ran, ran. By times: the one that would have been the last isn't there.
    await finish(id, end, end.rule.type === "day" ? "over" : "failed", task);
  }

  async function consider(run: SeenRun): Promise<void> {
    const { ends } = await load();
    const end = ends[run.taskId];
    if (!end || end.phase === "over") return;
    const at = Date.parse(run.at);
    const byHand = run.trigger === "manual" && end.again !== undefined && at >= end.again - CLOCK_MS;
    const byClock =
      (run.trigger === "scheduled" || run.trigger === "webhook") && at >= Date.parse(end.since) - CLOCK_MS;
    if (!byHand && !byClock) return;
    const mine = going.get(run.taskId) ?? new Map<string, number>();
    going.set(run.taskId, mine);
    if (!run.over) {
      if (!mine.has(run.runId) && !end.counted.includes(run.runId)) {
        mine.set(run.runId, at);
        onChange(); // the last date counts it
        await look(run.taskId, end);
      }
      return;
    }
    const known = mine.delete(run.runId);
    if (end.counted.includes(run.runId)) return;
    const worked = WORKED.has(run.status);
    if (worked) {
      if (end.phase !== "on") end.worked = true;
      end.counted.push(run.runId);
      await save();
    } else if (!known && end.phase === "on") return; // an old failure, read again
    const task = tasks.find((one) => one.id === run.taskId);
    const last = end.waits === undefined || Math.abs(at - end.waits) < CLOCK_MS || at > end.waits;
    if (end.phase !== "on" && last) {
      delete end.waits;
      if (byHand) delete end.again;
      if (runningOf(run.taskId)) return;
      // Two that overlapped at the end: enough of them worked, whichever ended last.
      const enough = end.rule.type === "day" ? worked || end.worked : countable(end) <= 0;
      if (enough) return finish(run.taskId, end, "over", task);
      if (!worked && end.phase !== "failed") return finish(run.taskId, end, "failed", task);
      if (!worked) return save();
    }
    await look(run.taskId, end);
  }

  async function round(): Promise<void> {
    const { ends } = await load();
    for (const [id, end] of Object.entries(ends)) {
      if (tasks.length && !tasks.some((task) => task.id === id)) {
        // Gone from T3's list for a while, with others in it: it was deleted.
        const since = missing.get(id) ?? now();
        missing.set(id, since);
        if (now() - since < FORGET_MS) continue;
        delete ends[id];
        await save();
        continue;
      }
      missing.delete(id);
      await look(id, end);
    }
  }
  const quietly = (does: () => Promise<void>) =>
    void serial(does).catch((error: Error) => log(`routine end: ${error.message}`));

  async function switchOn(id: string) {
    if (!(await free(id)))
      throw fail("This routine is held by something else: its bot's pause, a limit or its author.", 409);
    await setEnabled(id, true);
  }
  let timer: ReturnType<typeof setInterval> | null = null;
  const settled = (id: string) => {
    const end = state?.ends[id];
    return end ? viewOf(end) : null;
  };

  return {
    load,
    start() {
      timer ??= setInterval(() => quietly(round), tickMs);
      timer.unref?.();
    },
    close() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    tick: () => serial(round),
    noticeTasks(next: readonly EndTask[]) {
      tasks = next;
      quietly(round);
    },
    /** Every look at a run (`createRoutineHistory`'s `onRun`). */
    noticeRun: (run: SeenRun) =>
      serial(() => consider(run)).catch((error: Error) => log(`routine end: ${error.message}`)),
    /**
     * Whether its end keeps a routine off: whoever would switch it on asks. While the file can't be read the copy beside it answers;
     * with neither, no routine is held: most have no end, and one that has goes off again once it is read.
     */
    async holds(id: string): Promise<boolean> {
      const found = await load().catch(async () => (await readObject(copy).catch(() => null)) as Partial<State> | null);
      const phase = found?.ends?.[id]?.phase;
      return phase !== undefined && phase !== "on";
    },
    /** Until when a routine still runs, and how many times at most; null for one with no end. */
    async endOf(id: string): Promise<{ until: number; left: number } | null> {
      const end = (await load()).ends[id];
      const where = zone();
      if (!end || (end.rule.type === "day" && !where)) return null;
      return {
        until: end.rule.type === "day" ? endOfDay(end.rule.day, where!) - 1 : Infinity,
        left: Math.max(0, countable(end) - runningOf(id)),
      };
    },
    async views(): Promise<Record<string, RoutineEndView>> {
      const { ends } = await load();
      return Object.fromEntries(
        Object.entries(ends).map(([id, end]) => [id, viewOf(end, end.phase === "on" ? runningOf(id) : 0)]),
      );
    },

    /** Sets when it ends, or takes the end away (`null`). A routine its end had stopped goes on again. */
    set: (id: string, rule: RoutineEndRule | null, notify = true) =>
      serial(async () => {
        const { ends } = await load();
        const before = ends[id];
        const stopped = before && before.phase !== "on";
        if (rule?.type === "day" && !(endOfDay(rule.day, zone() ?? "UTC") > now()))
          throw fail("Pick a day that is still to come.", 400);
        // A new number starts to count now; a day doesn't count.
        const same = before && JSON.stringify(before.rule) === JSON.stringify(rule);
        if (rule)
          ends[id] =
            same && !stopped
              ? { ...before, notify }
              : { rule, notify, since: new Date(now()).toISOString(), counted: [], phase: "on" };
        else delete ends[id];
        try {
          if (stopped) await switchOn(id);
        } catch (error) {
          ends[id] = before!;
          throw error;
        }
        await save();
        quietly(round);
        return settled(id);
      }),
    /** A last run that failed: run it again (it counts), or let it end as it is. */
    again: (id: string) =>
      serial(async () => {
        const end = (await load()).ends[id];
        if (end?.phase !== "failed") throw fail("Its last run didn't fail.", 409);
        if (end.again && now() - end.again < UNSEEN_MS) return settled(id); // pressed twice
        end.again = now();
        await save();
        try {
          await runTask(id);
        } catch (error) {
          delete end.again;
          await save();
          throw error;
        }
        return settled(id);
      }),
    letEnd: (id: string) =>
      serial(async () => {
        const end = (await load()).ends[id];
        if (end?.phase !== "failed") throw fail("Its last run didn't fail.", 409);
        end.phase = "over";
        end.endedAt = new Date(now()).toISOString();
        await save();
        return settled(id);
      }),
  };
}
export type RoutineEnds = ReturnType<typeof createRoutineEnds>;

export const ENDS_ROUTE = "/api/routine-ends";
export const END_ROUTE = /^\/api\/routine-ends\/([\w:%.-]{1,900})(?:\/(again|finish))?$/;
/**
 * The server owner's, behind the gateway's session:
 *   GET    /api/routine-ends              -> { ends: Record<task id, RoutineEndView> }
 *   PUT    /api/routine-ends/:id          { rule: RoutineEndRule | null, notify } -> { end }
 *   POST   /api/routine-ends/:id/again    a last run that failed, once more
 *   POST   /api/routine-ends/:id/finish   let it end as it is
 */
export function createRoutineEndRoutes({
  ends,
  known,
  send,
  readBody,
  checkOrigin,
}: {
  ends: RoutineEnds;
  /** Whether T3 has this routine and it repeats. */
  known: (id: string) => boolean;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    const answer = (status: number, body: unknown) => (send(res, status, body, { "cache-control": "no-store" }), true);
    const match = END_ROUTE.exec(url.pathname);
    if (!match && url.pathname !== ENDS_ROUTE) return false;
    try {
      if (!match)
        return req.method === "GET" ? answer(200, { ends: await ends.views() }) : answer(405, { error: "Use GET" });
      if (req.method !== (match[2] ? "POST" : "PUT")) return answer(405, { error: match[2] ? "Use POST" : "Use PUT" });
      if (!checkOrigin(req)) return answer(403, { error: "cross-origin request refused" });
      const id = decodeURIComponent(match[1]!);
      if (!ID.test(id) || !known(id)) return answer(404, { error: "Not found" });
      if (match[2]) return answer(200, { end: await (match[2] === "again" ? ends.again(id) : ends.letEnd(id)) });
      const body = (await readBody(req, 1024)) ?? {};
      const rule = body.rule === null ? null : parseEndRule(body.rule);
      if (rule === null && body.rule !== null) return answer(400, { error: "Say a day or a number of times." });
      return answer(200, { end: await ends.set(id, rule, body.notify !== false) });
    } catch (error) {
      const { status } = error as { status?: number };
      if (!status) log(error as Error);
      return answer(status ?? 502, { error: status ? (error as Error).message : "Kinbot couldn't do that just now." });
    }
  };
}
const log = (error: Error) => console.error("routine end:", error.message);

// Whose a routine is (organizations stage 4). T3 is the scheduler and knows no people, so a routine a person of an organization had
// their bot make would later run as the server owner's: with the bot's Vault, connectors and memory, long after the person left.
// So Kinbot keeps, by T3's routine id, the person who asked for it. Each run is judged by what that person holds when it runs
// (`late-work.mts` finds the run, `guest-turn-tools.mts` judges it), and a routine whose author left the organization or lost
// "Routines" is turned off in T3, shown as paused with the reason, until someone who may manage it takes it over.
//
// - No record means the server owner's: every routine from before this, and every one made on the owner's own pages.
// - Who changes what a routine does (its prompt, its schedule, where it runs, its check) becomes its author. A new name or the
//   switch alone doesn't: that would hand one person's words another's permissions.
// - A person's call is written down before T3 gets it. When T3's answer never comes, the routine that shows up is that person's.
// - "Run now" by a person is that person's run too, whoever's the routine is.
// - A routine that changes hands, or is deleted, leaves the runs it already fired with who had it then. That is kept for good: the
//   conversation such a run was in may wake by itself at any time, and Kinbot can't tell when it no longer will.
// The file is the gateway's: bots neither read nor write it. If it can't be read, nothing is overwritten and what a routine's run may
// do can't be told, so a run is refused what needs a role; the owner's own chats and turns are untouched.
import { randomUUID } from "node:crypto";
import { promises as fs, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { PausedWhy, RoutineAuthorView } from "../shared/routine-authors.mts";
import { effectivePermissions, type Held } from "../shared/permissions.mts";
import { cleanName, type MessageAuthor } from "./room-author.mts";
import { replaceFile } from "./safe-write.mts";

export type RoutineAuthor = { personId: string; name: string; orgId: string; bot: string };
type Entry = {
  author: RoutineAuthor;
  /** Since when it is theirs. */ at: number;
  /** Kinbot turned it off because its author may no longer run it. */ held?: boolean;
  /** Deleted in T3: only the runs it fired are left. */ gone?: boolean;
  /** It was the server owner's before a person changed it: only they delete it. */ owners?: boolean;
};
/** Who had a routine before, and when. */
type Former = { author: RoutineAuthor; from: number; until: number };
type Start = { at: number; author: RoutineAuthor | null };
type State = {
  version: 1;
  tasks: Record<string, Entry>;
  /** A routine a person's call is making: its id isn't known yet. `known`: the ones there were. */
  pending: Record<string, { author: RoutineAuthor; at: number; known: string[]; alone?: boolean }>;
  /** Who pressed "Run now", newest last. */
  starts: Record<string, Start[]>;
  former: Record<string, Former[]>;
  /** The routines of a private chat, by the person whose chat it was: theirs alone for good, wherever they answer later. */
  alone: Record<string, string>;
};
/** A run as T3 names it: its message, and when T3 took it. */
export type FiredRun = { messageId: string | null; requestedAt?: unknown };
export type AuthoredTask = {
  id: string;
  projectId?: string | null;
  threadId?: string | null;
  enabled?: boolean;
  createdBy?: unknown;
  schedule?: { type?: string; runAt?: string } | null;
  lastRunAt?: string | null;
};

/** How far apart the clocks of T3 and the gateway may be. */
export const CLOCKS_MS = 60_000;
const PENDING_MS = 10 * 60_000;
/** Past these a run older than the first one kept can't be told whose it is. */
const STARTS_KEPT = 500;
/** How long after its start a run of a paused routine is still looked for, to stop it. */
const RUN_MS = 24 * 3_600_000;
/** T3 names a run after the moment it took the call: that is this close to when the gateway passed it on. */
const START_WINDOW_MS = 60_000;
const START_RACE_MS = 2_000;
/** How long before a run a check that is running now may have begun. */
const CHECK_MS = 2 * 60_000;
/** What a call may name without changing what the routine does. */
const HARMLESS = new Set(["scheduledTaskId", "title", "clientRequestId", "enabled"]);

const isObject = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const failed = (result: unknown) => isObject(result) && result.isError === true;
/** Whether a save from the owner's page (T3's whole task) changes what the routine does, rather than its name, model or switch. */
export const changesRoutine = (
  asked: Readonly<Record<string, unknown>>,
  now: Readonly<Record<string, unknown>> | undefined,
): boolean =>
  ["prompt", "schedule", "projectId", "threadId"].some(
    (key) => asked[key] !== undefined && !isDeepStrictEqual(asked[key], now?.[key]),
  );

/** What fired a run, and when, by the id T3 gives its message; a webhook's names its delivery and no time. */
function firedBy(taskId: string, messageId: string | null): { trigger: string | null; at: number } {
  const prefix = `scheduled-task-message:${taskId}:`;
  const tail = messageId?.startsWith(prefix) ? messageId.slice(prefix.length) : "";
  if (tail.startsWith("webhook:")) return { trigger: "webhook", at: NaN };
  const [, at, trigger] = /^(\d+):(\w+)$/.exec(tail) ?? [];
  return { trigger: trigger ?? null, at: Number(at ?? NaN) };
}
const sameAuthor = (one: RoutineAuthor, other: RoutineAuthor) =>
  one.personId === other.personId && one.orgId === other.orgId && one.bot === other.bot;

/** The id of the routine T3 says it saved, in either copy MCP sends; null when it doesn't say. */
export function savedRoutineId(result: unknown): string | null {
  if (!isObject(result)) return null;
  let data: unknown = result.structuredContent;
  if (!isObject(data))
    try {
      data = JSON.parse(result.content[0].text);
    } catch {
      return null;
    }
  if (!isObject(data)) return null;
  const task = data.task ?? data.scheduledTask;
  for (const id of [task?.id, data.scheduledTaskId, data.taskId, data.id]) if (typeof id === "string" && id) return id;
  return null;
}

export function createRoutineAuthors({
  file,
  rights,
  orgOf,
  tasks,
  freshTasks,
  projectOf,
  setEnabled,
  ready = () => true,
  onMissed = () => {},
  mayResume = async () => true,
  stopRuns = async () => {},
  privateThreads = async () => new Map(),
  onChange = () => {},
  now = Date.now,
  log = (line) => console.log(line),
}: {
  file: string;
  /** What a person holds now in the bot's organization, null when nothing. */
  rights: (personId: string, slug: string) => Held | null;
  orgOf: (slug: string) => string | null;
  /** T3's routines, as last heard. */
  tasks: () => readonly AuthoredTask[];
  /** The same, asked of T3 now. */
  freshTasks: () => Promise<readonly AuthoredTask[]>;
  projectOf: (slug: string) => Promise<string | null>;
  setEnabled: (id: string, enabled: boolean) => Promise<unknown>;
  /** Whether what people hold can be read yet. Until it can, nobody is taken to have left: no routine is paused or refused. */
  ready?: () => boolean;
  /** A one-off's time passed while Kinbot had it off. */
  onMissed?: (task: AuthoredTask, at: string) => void;
  /** Whether nothing else (a spend cap) holds the routine. */
  mayResume?: (id: string) => Promise<boolean>;
  /** Stops what these routines are running now. */
  stopRuns?: (ids: ReadonlySet<string>) => Promise<void>;
  /** The private chats' conversations, each with the person whose it is. */
  privateThreads?: () => Promise<ReadonlyMap<string, string>>;
  onChange?: () => void;
  now?: () => number;
  log?: (line: string) => void;
}) {
  let state: State = { version: 1, tasks: {}, pending: {}, starts: {}, former: {}, alone: {} };
  let broken = false;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const { version, former = {}, alone = {}, ...rest } = parsed ?? {};
    if (version !== 1 || ![rest.tasks, rest.pending, rest.starts, former, alone].every(isObject))
      throw new Error("not a routine authors file");
    state = { ...rest, version, former, alone };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      broken = true;
      log(`routine authors: couldn't read (${(error as Error).message})`);
    }
  }
  let writes: Promise<void> = Promise.resolve();
  const save = () => {
    const snapshot = `${JSON.stringify(state, null, 2)}\n`;
    writes = writes
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await replaceFile(file, snapshot, 0o600);
      });
    return writes;
  };
  const usable = () => {
    if (broken) throw new Error("Kinbot can't read whose the routines are.");
  };

  const held = (author: RoutineAuthor): Held | null =>
    orgOf(author.bot) === author.orgId ? rights(author.personId, author.bot) : null;
  /** Why the author may not have a routine run now, or null: they may, or it can't be told yet. */
  function lost(author: RoutineAuthor): PausedWhy | null {
    if (!ready()) return null;
    const has = held(author);
    return !has ? "left" : effectivePermissions(has).org.routines ? null : "no-permission";
  }
  /** The author as the tool guard judges one: with the role they have now. */
  const asAuthor = (author: RoutineAuthor): MessageAuthor => ({
    personId: author.personId,
    name: author.name,
    serverOwner: false,
    role: held(author)?.role ?? null,
  });
  /** Who had the routine at a moment, by T3's clock: the one after a change of hands only from it on. */
  const authorAt = (taskId: string, at = now()): RoutineAuthor | null => {
    const entry = state.tasks[taskId];
    if (entry && entry.at <= at) return entry.author;
    return state.former[taskId]?.findLast((one) => one.from <= at && at < one.until)?.author ?? null;
  };
  const pendingFor = (taskId: string, slug: string) =>
    Object.values(state.pending).filter((one) => !one.known.includes(taskId) && one.author.bot === slug);

  /** Whoever had the routine at any moment between `from` and `to`, which are T3's times: near a change of hands, both. */
  const holders = (taskId: string, from: number, to: number): RoutineAuthor[] => {
    const entry = state.tasks[taskId];
    return [
      ...(state.former[taskId] ?? []).filter((one) => one.from - CLOCKS_MS <= to && from <= one.until + CLOCKS_MS),
      ...(entry && entry.at - CLOCKS_MS <= to ? [entry] : []),
    ].map(({ author }) => author);
  };

  /**
   * Everyone a run of this routine is judged by: who had the routine when T3 fired it, and who pressed "Run now". Empty for the
   * server owner's. Throws when it can't be told.
   */
  function whoseRun(taskId: string, { messageId, requestedAt }: FiredRun, slug: string): RoutineAuthor[] {
    usable();
    const fired = firedBy(taskId, messageId);
    // A message that waited in T3's queue was written at the first of these and ran at the second.
    const times = [fired.at, Date.parse(String(requestedAt ?? ""))].filter(Number.isFinite);
    const found = times.length
      ? holders(taskId, Math.min(...times), Math.max(...times))
      : holders(taskId, -Infinity, Infinity);
    if (!state.tasks[taskId]) for (const one of pendingFor(taskId, slug)) found.push(one.author);
    if (fired.trigger === "scheduled" || fired.trigger === "webhook") return found;
    const starts = state.starts[taskId] ?? [];
    const at = times[0];
    if (starts.length >= STARTS_KEPT && !((at ?? -Infinity) >= starts[0]!.at))
      throw new Error("Kinbot can't tell who started this run.");
    // The gateway writes a start down before T3 gets it. Of two this close, which one T3 took first can't be told: both count.
    const near = at === undefined ? [] : starts.filter((one) => Math.abs(at - one.at) <= START_RACE_MS);
    const last =
      at === undefined
        ? starts.findLast((one) => now() - one.at <= RUN_MS)
        : starts.findLast((one) => one.at <= at && at - one.at <= START_WINDOW_MS);
    for (const by of new Set([...near, last])) if (by?.author) found.push(by.author);
    return found;
  }

  /** The routine is nobody's from now on (the owner's); the runs it fired stay with who had it. */
  const close = (taskId: string): Former | null => {
    const entry = state.tasks[taskId];
    if (!entry) return null;
    const past = { author: entry.author, from: entry.at, until: now() };
    state.former[taskId] = [...(state.former[taskId] ?? []), past];
    delete state.tasks[taskId];
    return past;
  };
  /** The routine is this person's from now on. Gives what takes it back, and what says T3 did it. */
  const give = (taskId: string, author: RoutineAuthor) => {
    const before = state.tasks[taskId];
    if (before && !before.gone && sameAuthor(before.author, author))
      return { undo: () => {}, done: () => void delete before.held };
    const past = close(taskId);
    const mine: Entry = {
      author,
      at: now(),
      ...(before?.held ? { held: true } : {}),
      // With no record it was the owner's, unless it is one a person's call made and T3 never named.
      ...((before ? before.owners : !pendingFor(taskId, author.bot).length) ? { owners: true } : {}),
    };
    state.tasks[taskId] = mine;
    return {
      undo: () => {
        if (state.tasks[taskId] !== mine) return; // Somebody else's since
        if (before) state.tasks[taskId] = before;
        else delete state.tasks[taskId];
        state.former[taskId] = (state.former[taskId] ?? []).filter((one) => one !== past);
      },
      // Until T3 answered, a run may still have carried the words from before.
      done: () => {
        if (past) past.until = now();
        delete mine.held;
      },
    };
  };
  const forget = async (taskId: string) => {
    if (!close(taskId)) return;
    await save();
    onChange();
  };
  /** Deleted in T3. What it is running goes on, with who had it. */
  const deleted = async (taskId: string) => {
    if (!state.tasks[taskId]) return;
    state.tasks[taskId].gone = true;
    await save();
    onChange();
  };
  /**
   * Turned on again after Kinbot had it off, unless something else holds it (then false). A one-off whose time passed meanwhile
   * can't run any more: that is said instead.
   */
  const resume = async (taskId: string, list: readonly AuthoredTask[]): Promise<boolean> => {
    if (!(await mayResume(taskId))) return false;
    const task = list.find(({ id }) => id === taskId);
    const due = task?.schedule?.type === "once" ? Date.parse(task.schedule.runAt ?? "") : NaN;
    if (!(due <= now())) await setEnabled(taskId, true);
    else if (!(Date.parse(task!.lastRunAt ?? "") >= due)) onMissed(task!, new Date(due).toISOString());
    return true;
  };

  /** A routine is running as `author` from now on; `null`, the server owner. */
  async function start(taskId: string, author: RoutineAuthor | null) {
    const starts = state.starts[taskId] ?? [];
    // The owner's matter only after a person's: with none before, no record is the owner's.
    if (!author && !starts.at(-1)?.author) return;
    state.starts[taskId] = [...starts, { at: now(), author }].slice(-STARTS_KEPT);
    await save();
  }

  /**
   * A bot is about to call one of T3's routine tools for `author` (null: the server owner). Says why it can't, or what to do with
   * T3's answer.
   */
  async function calling(
    name: string,
    args: Record<string, unknown>,
    author: RoutineAuthor | null,
    /** Asked in the author's private chat. */
    { alone = false }: { alone?: boolean } = {},
  ): Promise<{ refused: string } | { answered: (result: unknown) => Promise<void> } | null> {
    if (broken)
      return author ? { refused: "Kinbot can't record whose this routine is right now. Try again later." } : null;
    if (name === "run_scheduled_task_now") {
      const id = String(args.taskId ?? "");
      const entry = state.tasks[id];
      if (entry && lost(entry.author)) return { refused: PAUSED };
      await start(id, author);
      return null;
    }
    if (name === "delete_scheduled_task") {
      const id = String(args.scheduledTaskId ?? "");
      return {
        answered: async (result) => {
          if (!failed(result)) await deleted(id);
        },
      };
    }
    if (name !== "schedule_task") return null;
    const id = typeof args.scheduledTaskId === "string" ? args.scheduledTaskId : null;
    if (!id) {
      if (!author) return null;
      const key = randomUUID();
      const known = await freshTasks().catch(() => null);
      if (!known) return { refused: "Kinbot couldn't read T3's routines just now. Try again in a few seconds." };
      const asked = now();
      state.pending[key] = { author, at: asked, known: known.map((task) => task.id), ...(alone ? { alone } : {}) };
      await save();
      return {
        answered: async (result) => {
          const made = savedRoutineId(result);
          // Not told which: `notice` finds it.
          if (!failed(result) && !made) return;
          delete state.pending[key];
          // One there already was, given back for a call made again, stays whose it is.
          if (!failed(result) && !known.some((task) => task.id === made)) {
            state.tasks[made!] ??= { author, at: asked };
            if (alone) state.alone[made!] ??= author.personId;
          }
          await save();
          onChange();
        },
      };
    }
    const before = state.tasks[id];
    const changes =
      Object.keys(args).some((key) => !HARMLESS.has(key) && args[key] !== undefined) ||
      (args.enabled === true && before !== undefined && lost(before.author) !== null);
    if (!changes) return null;
    // A person's before T3 hears of it; the owner's only once T3 did it.
    const given = author ? give(id, author) : null;
    if (given) await save();
    return {
      answered: async (result) => {
        if (failed(result)) {
          given?.undo();
          return save();
        }
        if (given) given.done();
        else close(id);
        await save();
        onChange();
        if (before?.held && args.enabled === undefined)
          await freshTasks()
            .then((list) => resume(id, list))
            .catch((error: Error) => log(`routine authors: couldn't resume ${id} (${error.message})`));
      },
    };
  }

  let enforcing: Promise<void> | null = null;
  let again = false;
  /** The routines being taken over now: a check leaves them alone. */
  const taking = new Set<string>();

  /** The server owner takes a routine over: from now on it is theirs, and it runs again if Kinbot had paused it. */
  async function takeOver(taskId: string): Promise<boolean> {
    usable();
    const entry = state.tasks[taskId];
    if (!entry || entry.gone) return false;
    // T3 says at once that it is on again, and a check that still finds it the other person's would turn it off after that.
    taking.add(taskId);
    try {
      await enforcing;
      if (entry.held) await resume(taskId, await freshTasks());
      await forget(taskId);
    } finally {
      taking.delete(taskId);
    }
    return true;
  }

  /** The server owner's own page changed a routine: `changes`, what it does rather than its name or its switch. */
  async function ownerDid(action: "upsert" | "delete" | "runNow", taskId: string, changes: boolean) {
    if (broken) return;
    if (action === "runNow") await start(taskId, null);
    else if (action === "delete") await deleted(taskId);
    else if (changes) await forget(taskId);
  }

  /** A person set what runs before a routine: it is theirs now. Null, the owner did: it is the owner's. */
  async function changed(taskId: string, author: RoutineAuthor | null) {
    usable();
    if (!author) return forget(taskId);
    give(taskId, author);
    await save();
    onChange();
  }

  async function pass() {
    if (!ready()) return;
    let dirty = false;
    for (const [key, one] of Object.entries(state.pending)) {
      // Given up on only with a list read now: the last one heard may be from before the routine, or none yet.
      const over = now() - one.at >= PENDING_MS;
      const list = over ? await freshTasks().catch(() => null) : tasks();
      const project = await projectOf(one.author.bot).catch(() => null);
      if (!list || !project) continue;
      const made = list.find(
        (task) =>
          !one.known.includes(task.id) &&
          !state.tasks[task.id] &&
          task.projectId === project &&
          task.createdBy !== "user",
      );
      if (made) {
        state.tasks[made.id] = { author: one.author, at: one.at };
        if (one.alone) state.alone[made.id] ??= one.author.personId;
      }
      if (made || over) {
        delete state.pending[key];
        dirty = true;
      }
    }
    const chats = await privateThreads().catch(() => new Map<string, string>());
    for (const { id, threadId } of tasks()) {
      const whose = threadId ? chats.get(threadId) : undefined;
      if (!whose || state.alone[id]) continue;
      state.alone[id] = whose;
      dirty = true;
    }
    const off = new Set<string>();
    /** Whether the routine's record changed. */
    async function check(task: AuthoredTask, entry: Entry): Promise<boolean> {
      if (lost(entry.author)) {
        // A run it already started is stopped too.
        if (task.enabled === true || now() - Date.parse(task.lastRunAt ?? "") < RUN_MS) off.add(task.id);
        if (task.enabled !== true) return false;
        entry.held = true;
        await save(); // On disk before it is off, so a gateway that stops now still knows why
        if (taking.has(task.id) || state.tasks[task.id] !== entry) return false; // Someone else's since
        await setEnabled(task.id, false);
        log(`routine authors: ${task.id} paused, its author may not run it any more`);
        return true;
      }
      if (!entry.held || (task.enabled !== true && !(await resume(task.id, tasks())))) return false;
      delete entry.held;
      return true;
    }
    for (const task of tasks()) {
      const entry = state.tasks[task.id];
      if (!entry || entry.gone || taking.has(task.id)) continue;
      try {
        if (await check(task, entry)) dirty = true;
      } catch (error) {
        // The others go on; this one is asked again at the next pass (`enforce`, every 15 s).
        log(`routine authors: couldn't switch ${task.id} (${(error as Error).message})`);
      }
    }
    if (dirty) {
      await save();
      onChange();
    }
    if (off.size) await stopRuns(off);
  }
  /** Turns off what may no longer run, and on again what may. Asked at every change of T3's routines and of a person's access. */
  function enforce(): Promise<void> {
    if (broken) return Promise.resolve();
    if (enforcing) {
      again = true;
      return enforcing;
    }
    return (enforcing = (async () => {
      do {
        again = false;
        await pass().catch((error: Error) => log(`routine authors: couldn't check (${error.message})`));
      } while (again);
    })().finally(() => {
      enforcing = null;
    }));
  }

  return {
    asAuthor,
    author: (personId: string, name: string, bot: string): RoutineAuthor | null => {
      const orgId = orgOf(bot);
      return orgId ? { personId, name: cleanName(name), orgId, bot } : null;
    },
    whoseRun,
    calling,
    changed,
    start,
    takeOver,
    ownerDid,
    enforce,
    /** The person a routine runs for, null for the server owner's. Throws when it can't be told. */
    authorOf: (taskId: string): RoutineAuthor | null => {
      usable();
      return state.tasks[taskId]?.author ?? null;
    },
    /** Whose private chat it was born in, or null: nobody else is told of it. Throws when it can't be told. */
    aloneOf: (taskId: string): string | null => {
      usable();
      return state.alone[taskId] ?? null;
    },
    /**
     * It answers in this person's private chat: theirs alone from now on. Written down before it leaves the chat. With nobody named, it
     * is whoever it runs for's, or nobody's but the server owner's.
     */
    keepAlone: async (taskId: string, personId: string | null): Promise<void> => {
      usable();
      if (state.alone[taskId]) return;
      state.alone[taskId] = personId ?? state.tasks[taskId]?.author.personId ?? "";
      await save();
    },
    /** Whether only the server owner deletes it: theirs, or theirs before a person changed it. */
    ownersToDelete: (taskId: string): boolean => {
      usable();
      const entry = state.tasks[taskId];
      return !entry || entry.owners === true;
    },
    /** Whether a routine was the server owner's at `at` (now, when that isn't known), for sure. */
    isOwners: (taskId: string, slug: string, at?: number) =>
      !broken && !authorAt(taskId, at) && !pendingFor(taskId, slug).length,
    /** Whose spend a run of a routine that was asked for at `at` is; null, the server owner's. */
    spender: (taskId: string, at?: number): { personId: string; orgId: string } | null => {
      const author = broken ? null : authorAt(taskId, at);
      return author && { personId: author.personId, orgId: author.orgId };
    },
    /** Everyone a check that runs now, before a routine, may have been started for. */
    whoseCheck: (taskId: string): RoutineAuthor[] => {
      usable();
      return holders(taskId, now() - CHECK_MS, now());
    },
    /** Whether anything of this bot's may run for a person. A file that can't be read: it may. */
    concerns: (slug: string) =>
      broken ||
      Object.values(state.tasks).some((entry) => entry.author.bot === slug) ||
      Object.values(state.former).some((past) => past.some((one) => one.author.bot === slug)) ||
      Object.values(state.pending).some((one) => one.author.bot === slug) ||
      Object.values(state.starts).some((starts) => starts.some((one) => one.author?.bot === slug)),
    /** Whether a routine may be started now (a webhook asks). */
    mayRun: (taskId: string) => (!broken && state.tasks[taskId] ? lost(state.tasks[taskId].author) === null : true),
    view: (): Record<string, RoutineAuthorView> =>
      Object.fromEntries(
        Object.entries(state.tasks)
          .filter(([, { gone }]) => !gone)
          .map(([id, { author }]) => [id, { name: author.name, paused: lost(author) }]),
      ),
  };
}
export type RoutineAuthors = ReturnType<typeof createRoutineAuthors>;
const PAUSED =
  "This routine is paused: the person it runs for left the organization or may no longer have routines. Whoever may manage routines can take it over by turning it on or changing it.";

/** `GET /api/routine-authors` and `POST /api/routine-authors/<id>/take-over`; the server owner's, behind the gateway's session. */
export async function handleRoutineAuthors(
  authors: Pick<RoutineAuthors, "view" | "takeOver" | "authorOf">,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  /** A routine of this bot's changed hands. */
  took: (bot: string) => void = () => {},
): Promise<boolean> {
  if (url.pathname !== "/api/routine-authors" && !url.pathname.startsWith("/api/routine-authors/")) return false;
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
    return true;
  };
  if (url.pathname === "/api/routine-authors")
    return req.method === "GET" ? send(200, { tasks: authors.view() }) : send(405, { error: "Use GET" });
  const [id, action, ...more] = url.pathname.slice("/api/routine-authors/".length).split("/");
  if (!id || action !== "take-over" || more.length) return send(404, { error: "Not found" });
  if (req.method !== "POST") return send(405, { error: "Use POST" });
  try {
    const taskId = decodeURIComponent(id);
    const author = authors.authorOf(taskId);
    if ((await authors.takeOver(taskId)) && author) took(author.bot);
    return send(200, { tasks: authors.view() });
  } catch {
    return send(502, { error: "Couldn't take the routine over. Try again." });
  }
}

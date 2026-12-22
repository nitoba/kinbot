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
  at: number;
  /** Kinbot turned it off because its author may no longer run it. */ held?: boolean;
};
type Start = { at: number; author: RoutineAuthor | null };
type State = {
  version: 1;
  tasks: Record<string, Entry>;
  /** A routine a person's call is making: its id isn't known yet. `known`: the ones there were. */
  pending: Record<string, { author: RoutineAuthor; at: number; known: string[] }>;
  /** Who pressed "Run now", newest last. */
  starts: Record<string, Start[]>;
};
export type AuthoredTask = {
  id: string;
  projectId?: string | null;
  enabled?: boolean;
  createdBy?: unknown;
  schedule?: { type?: string } | null;
  lastRunAt?: string | null;
};

const PENDING_MS = 10 * 60_000;
const STARTS_KEPT = 20;
/** How long after its start a run of a paused routine is still looked for, to stop it. */
const RUN_MS = 24 * 3_600_000;
/** T3 names a run after the moment it took the call: that is this close to when the gateway passed it on. */
const START_WINDOW_MS = 60_000;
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
  mayResume = async () => true,
  stopRuns = async () => {},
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
  /** Whether nothing else (a spend cap) holds the routine. */
  mayResume?: (id: string) => Promise<boolean>;
  /** Stops what these routines are running now. */
  stopRuns?: (ids: ReadonlySet<string>) => Promise<void>;
  onChange?: () => void;
  now?: () => number;
  log?: (line: string) => void;
}) {
  let state: State = { version: 1, tasks: {}, pending: {}, starts: {} };
  let broken = false;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed?.version !== 1 || ![parsed.tasks, parsed.pending, parsed.starts].every(isObject))
      throw new Error("not a routine authors file");
    state = parsed;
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
  /** Why the author may not have a routine run now, or null. */
  function lost(author: RoutineAuthor): PausedWhy | null {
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
  const pendingFor = (taskId: string, slug?: string) =>
    Object.entries(state.pending).filter(
      ([, one]) =>
        now() - one.at < PENDING_MS && !one.known.includes(taskId) && (slug === undefined || one.author.bot === slug),
    );

  /** Everyone a run of this routine is judged by; empty for the owner's. */
  function whoseRun(taskId: string, messageId: string | null, slug: string): RoutineAuthor[] {
    usable();
    const found: RoutineAuthor[] = [];
    if (state.tasks[taskId]) found.push(state.tasks[taskId].author);
    else for (const [, one] of pendingFor(taskId, slug)) found.push(one.author);
    const sent = /^scheduled-task-message:.*:(\d+):(\w+)$/.exec(messageId ?? "");
    if (sent?.[2] !== "scheduled") {
      const at = sent ? Number(sent[1]) : NaN;
      const starts = state.starts[taskId] ?? [];
      const by = Number.isFinite(at)
        ? starts.findLast((one) => one.at <= at + 2_000 && at - one.at <= START_WINDOW_MS)
        : starts.at(-1);
      if (by?.author) found.push(by.author);
    }
    return found;
  }

  const forget = async (taskId: string) => {
    if (!state.tasks[taskId]) return;
    delete state.tasks[taskId];
    await save();
    onChange();
  };
  /** Turned on again after Kinbot had it off, unless something else holds it. */
  const resume = async (taskId: string) => {
    if (await mayResume(taskId)) await setEnabled(taskId, true);
  };

  /** A routine is running as `author` from now on; `null`, the server owner. */
  async function start(taskId: string, author: RoutineAuthor | null) {
    if (!author && !state.starts[taskId]) return;
    state.starts[taskId] = [...(state.starts[taskId] ?? []), { at: now(), author }].slice(-STARTS_KEPT);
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
          if (!failed(result)) await forget(id);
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
      state.pending[key] = { author, at: now(), known: known.map((task) => task.id) };
      await save();
      return {
        answered: async (result) => {
          const made = savedRoutineId(result);
          // Not told which: `notice` finds it.
          if (!failed(result) && !made) return;
          delete state.pending[key];
          if (!failed(result)) state.tasks[made!] = { author, at: now() };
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
    if (author) {
      state.tasks[id] = { author, at: now(), ...(before?.held ? { held: true } : {}) };
      await save();
    }
    return {
      answered: async (result) => {
        if (failed(result)) {
          if (!author) return;
          if (before) state.tasks[id] = before;
          else delete state.tasks[id];
          await save();
          return;
        }
        if (!author) delete state.tasks[id];
        else if (state.tasks[id]) delete state.tasks[id].held;
        await save();
        onChange();
        if (before?.held && args.enabled === undefined)
          await resume(id).catch((error: Error) => log(`routine authors: couldn't resume ${id} (${error.message})`));
      },
    };
  }

  /** The server owner takes a routine over: from now on it is theirs, and it runs again if Kinbot had paused it. */
  async function takeOver(taskId: string): Promise<boolean> {
    usable();
    const entry = state.tasks[taskId];
    if (!entry) return false;
    if (entry.held) await resume(taskId);
    await forget(taskId);
    return true;
  }

  /** The server owner's own page changed a routine: `changes`, what it does rather than its name or its switch. */
  async function ownerDid(action: "upsert" | "delete" | "runNow", taskId: string, changes: boolean) {
    if (broken) return;
    if (action === "runNow") await start(taskId, null);
    else if (action === "delete" || changes) await forget(taskId);
  }

  /** A person set what runs before a routine: it is theirs now. Null, the owner did: it is the owner's. */
  async function changed(taskId: string, author: RoutineAuthor | null) {
    usable();
    if (!author) return forget(taskId);
    const before = state.tasks[taskId];
    state.tasks[taskId] = { author, at: now(), ...(before?.held ? { held: true } : {}) };
    await save();
    onChange();
  }

  let enforcing: Promise<void> | null = null;
  let again = false;
  async function pass() {
    let dirty = false;
    for (const [key, one] of Object.entries(state.pending)) {
      const project = await projectOf(one.author.bot).catch(() => null);
      const made = tasks().find(
        (task) =>
          !one.known.includes(task.id) &&
          !state.tasks[task.id] &&
          task.projectId === project &&
          task.createdBy !== "user",
      );
      if (made) state.tasks[made.id] = { author: one.author, at: one.at };
      if (made || now() - one.at >= PENDING_MS) {
        delete state.pending[key];
        dirty = true;
      }
    }
    const off = new Set<string>();
    for (const task of tasks()) {
      const entry = state.tasks[task.id];
      if (!entry) continue;
      if (lost(entry.author)) {
        // A run it already started is stopped too.
        if (task.enabled === true || now() - Date.parse(task.lastRunAt ?? "") < RUN_MS) off.add(task.id);
        if (task.enabled !== true) continue;
        entry.held = true;
        await save(); // On disk before it is off, so a gateway that stops now still knows why
        await setEnabled(task.id, false);
        log(`routine authors: ${task.id} paused, its author may not run it any more`);
        dirty = true;
      } else if (entry.held) {
        if (task.enabled !== true) {
          if (!(await mayResume(task.id))) continue;
          if (task.schedule?.type !== "once") await setEnabled(task.id, true);
        }
        delete entry.held;
        dirty = true;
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
    /** The person behind a routine, for a check that runs before it. */
    authorOf: (taskId: string) => state.tasks[taskId]?.author ?? null,
    /** Whether anything of this bot's may run for a person. A file that can't be read: it may. */
    concerns: (slug: string) =>
      broken ||
      Object.values(state.tasks).some((entry) => entry.author.bot === slug) ||
      Object.values(state.pending).some((one) => one.author.bot === slug && now() - one.at < PENDING_MS) ||
      Object.values(state.starts).some((starts) => starts.some((one) => one.author?.bot === slug)),
    /** Whether a routine may be started now (a webhook asks). */
    mayRun: (taskId: string) => (!broken && state.tasks[taskId] ? lost(state.tasks[taskId].author) === null : true),
    view: (): Record<string, RoutineAuthorView> =>
      Object.fromEntries(
        Object.entries(state.tasks).map(([id, { author }]) => [id, { name: author.name, paused: lost(author) }]),
      ),
  };
}
export type RoutineAuthors = ReturnType<typeof createRoutineAuthors>;
const PAUSED =
  "This routine is paused: the person it runs for left the organization or may no longer have routines. Whoever may manage routines can take it over by turning it on or changing it.";

/** `GET /api/routine-authors` and `POST /api/routine-authors/<id>/take-over`; the server owner's, behind the gateway's session. */
export async function handleRoutineAuthors(
  authors: Pick<RoutineAuthors, "view" | "takeOver">,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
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
    await authors.takeOver(decodeURIComponent(id));
    return send(200, { tasks: authors.view() });
  } catch {
    return send(502, { error: "Couldn't take the routine over. Try again." });
  }
}

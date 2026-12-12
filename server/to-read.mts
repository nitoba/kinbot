// "To read" on Home (issue #292): the result of a routine run, kept so it can be read without opening the chat. The chat
// keeps the history; this is only the short list of results nobody has opened yet. One small JSON file,
// <appDir>/to-read.json, written whole by one writer at a time (same shape of care as chat-links.mts).
//   GET  /api/to-read       -> { items }   the unread results, newest first
//   POST /api/to-read/read  { ids } or { all: true } -> { items }
// A routine's newer result replaces its older unread one (a daily summary is not a pile). A result that said "(pass)"
// or nothing never gets here (`routine-history.mts` only reports runs with something to read).
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { routineOwner, type RoutineRecord } from "./routine-alerts.mts";
import type { RoutineResult, RoutineTask } from "./routine-history.mts";
import { replaceFile } from "./safe-write.mts";

export type ToReadItem = {
  id: string;
  taskId: string;
  /** The routine's name, as T3 had it when the run finished. */
  title: string;
  bot: string;
  threadId: string;
  runId: string;
  /** When the run was asked for, ISO. */
  at: string;
  /** The start of the result, Markdown, cut to `TEXT_MAX`; a secret in it came out as a mark. */
  text: string;
  readAt: string | null;
};

type State = { version: 1; items: ToReadItem[] };

/** How much of a result the card keeps: the card shows a few lines, the chat has the rest. */
export const TEXT_MAX = 1200;
/** A run older than this when the gateway first sees it is history, not news. */
export const NEWS_MS = 24 * 3_600_000;
/** What is kept: unread for a month, read for a week (only to know it was read), and never more than this many. */
const UNREAD_KEEP_MS = 30 * 24 * 3_600_000;
const READ_KEEP_MS = 7 * 24 * 3_600_000;
const MAX_ITEMS = 200;
const ID = /^[\w:%.-]{1,600}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

const stamp = (value: unknown): string | null =>
  typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;

/** A stored item only where it has the shape: a damaged one is dropped, never repaired into something else. */
function parseItem(raw: unknown): ToReadItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  if (
    typeof v.id !== "string" ||
    !ID.test(v.id) ||
    typeof v.taskId !== "string" ||
    !ID.test(v.taskId) ||
    typeof v.threadId !== "string" ||
    !ID.test(v.threadId) ||
    typeof v.runId !== "string" ||
    !ID.test(v.runId) ||
    typeof v.bot !== "string" ||
    !SLUG.test(v.bot) ||
    typeof v.title !== "string" ||
    typeof v.text !== "string" ||
    !stamp(v.at)
  )
    return null;
  return {
    id: v.id,
    taskId: v.taskId,
    title: v.title.slice(0, 200),
    bot: v.bot,
    threadId: v.threadId,
    runId: v.runId,
    at: v.at as string,
    text: v.text.slice(0, TEXT_MAX),
    readAt: stamp(v.readAt),
  };
}

export function parseToRead(raw: unknown): ToReadItem[] {
  const items = (raw as State | null)?.items;
  return Array.isArray(items) ? items.flatMap((item) => parseItem(item) ?? []) : [];
}

export function createToRead({
  file,
  now = () => new Date().toISOString(),
  mask = (value) => value,
  onChange = () => {},
}: {
  file: string;
  now?: () => string;
  /** What a card may say: a secret a bot printed comes out as a mark (`createMasker().maskValue`). Applied on the way in and again on the way out. */
  mask?: <T>(value: T) => T;
  onChange?: () => void;
}) {
  let items: ToReadItem[] | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const queued = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job);
    chain = next.catch(() => {});
    return next;
  };
  async function read(): Promise<ToReadItem[]> {
    if (items) return items;
    try {
      items = parseToRead(JSON.parse(await fs.readFile(file, "utf8")));
    } catch {
      items = []; // a file that can't be read is nothing to read: no card is invented
    }
    return items;
  }
  async function save(next: ToReadItem[]) {
    const clock = Date.parse(now());
    const kept = next
      .filter((item) => {
        const age = clock - Date.parse(item.readAt ?? item.at);
        return item.readAt ? age < READ_KEEP_MS : age < UNREAD_KEEP_MS;
      })
      .toSorted((a, b) => b.at.localeCompare(a.at))
      .slice(0, MAX_ITEMS);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, JSON.stringify({ version: 1, items: kept } satisfies State, null, 2) + "\n", 0o600);
    items = kept;
    onChange();
  }
  const unread = (list: ToReadItem[]) =>
    mask(list.filter((item) => !item.readAt)).toSorted((a, b) => b.at.localeCompare(a.at));
  return {
    list: () => queued(async () => unread(await read())),
    /**
     * A routine run's result. False when it is not news: seen before (read or not), older than a day, or empty. The
     * routine's older unread result is read by this one.
     */
    add: (input: Omit<ToReadItem, "id" | "readAt" | "text"> & { text: string }) =>
      queued(async () => {
        const text = String(mask(input.text) ?? "")
          .trim()
          .slice(0, TEXT_MAX);
        const item = parseItem({ ...input, id: `${input.threadId}:${input.runId}`, text, readAt: null });
        if (!item || !text) return false;
        if (Date.parse(now()) - Date.parse(item.at) > NEWS_MS) return false;
        const before = await read();
        if (before.some((known) => known.id === item.id)) return false;
        const readAt = now();
        // A newer result of the same routine is the one to read; an older run showing up late never replaces it.
        if (before.some((known) => known.taskId === item.taskId && !known.readAt && known.at > item.at)) {
          await save([...before, { ...item, readAt }]);
          return false;
        }
        await save([
          ...before.map((known) => (known.taskId === item.taskId && !known.readAt ? { ...known, readAt } : known)),
          item,
        ]);
        return true;
      }),
    /** Reads these (or all of them). Returns what is still unread. */
    markRead: ({ ids, all }: { ids?: readonly string[]; all?: boolean }) =>
      queued(async () => {
        const before = await read();
        const readAt = now();
        const next = before.map((item) =>
          !item.readAt && (all || ids?.includes(item.id)) ? { ...item, readAt } : item,
        );
        if (next.some((item, index) => item !== before[index])) await save(next);
        return unread(next);
      }),
    /** A deleted chat takes its results with it: nothing to read there any more. */
    forgetThread: (threadId: string) =>
      queued(async () => {
        const before = await read();
        const next = before.filter((item) => item.threadId !== threadId);
        if (next.length !== before.length) await save(next);
      }),
  };
}

type OwnerBot = Parameters<typeof routineOwner>[1][number] & { slug: string; hidden?: boolean };

/**
 * What the gateway does with a run's result (routine-history.mts `onResult`): it is to read when the routine is a bot's own,
 * for sure. A routine nobody owns, one whose owner can't be told, a hidden helper's, and the bot's memory tidying are not news
 * for the person, and the chat keeps them.
 */
export function resultKeeper({
  bots,
  record,
  store,
}: {
  bots: () => Promise<OwnerBot[]>;
  record: (taskId: string) => Promise<RoutineRecord | null | undefined>;
  store: Pick<ReturnType<typeof createToRead>, "add">;
}) {
  return async (result: RoutineResult, task: RoutineTask): Promise<boolean> => {
    const owner = routineOwner(task, await bots(), await record(task.id));
    if (!owner || owner === "ambiguous" || owner.hidden || owner.memoryTidyRoutineId === task.id) return false;
    return store.add({
      taskId: task.id,
      title: task.title ?? "",
      bot: owner.slug,
      threadId: result.threadId,
      runId: result.runId,
      at: result.at,
      text: result.text,
    });
  };
}

const ROUTE = "/api/to-read";

export function createToReadRoutes({
  store,
  send,
  readBody,
  requireJson,
  checkOrigin,
}: {
  store: ReturnType<typeof createToRead>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname === ROUTE && req.method === "GET")
        return (send(res, 200, { items: await store.list() }, noStore), true);
      if (url.pathname !== `${ROUTE}/read` || req.method !== "POST") return false;
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      requireJson(req);
      const body = ((await readBody(req, 8 << 10)) ?? {}) as { ids?: unknown; all?: unknown };
      const ids = Array.isArray(body.ids)
        ? body.ids.filter((id): id is string => typeof id === "string" && ID.test(id))
        : [];
      if (body.all !== true && !ids.length)
        return (send(res, 400, { error: "ids or all is required", code: "bad-to-read" }, noStore), true);
      return (
        send(res, 200, { items: await store.markRead(body.all === true ? { all: true } : { ids }) }, noStore),
        true
      );
    },
  };
}

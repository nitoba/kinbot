// Where the receipts are kept: a file per bot in the keys' folder, out of the bots' reach, with the newest lines only. What is kept
// of a call is what its card shows, never its arguments, with the secrets the gateway knows masked.
//
// A line is written before its call goes on, so one whose answer Kinbot never saw (it stopped meanwhile) is still there, and says so.
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { ReceiptOutcome, ReceiptWay, ReceiptWhat } from "../shared/receipt.mts";
import type { CallPlace } from "./call-approvals.mts";
import type { Back, UndoEnd } from "./receipt-ways.mts";
import { openNoLink, replaceFile } from "./safe-write.mts";

export type StoredLine = {
  id: string;
  at: string;
  app: { id: string; name: string };
  tool: string;
  toolTitle: string;
  what: ReceiptWhat;
  /** `paused`: Executor waits for a yes to it, so it hasn't run, unless it is `midway`: its tool had started, and asked something. */
  outcome: ReceiptOutcome | "paused";
  midway?: true;
  /** What Executor calls the thing it paused. */
  requestId?: string;
  /** Which of the calls paused together this is, and how many they are: their answer comes for all. */
  part?: { index: number; of: number };
  way: ReceiptWay;
  /** What Kinbot keeps to undo it; gone a day after it can't be any more. Never sent to a page. */
  back?: Back;
  undo?: ({ state: "doing" } | UndoEnd) & { at: string; by: { id: string | null; name: string } };
  asked?: { at: string; by: { id: string | null; name: string } };
  /** The conversations it may come from; null when that was never learned and may be a person's private chat; none: it couldn't be told. */
  from: CallPlace[] | null;
};

export const RECEIPT_LIMITS = Object.freeze({
  lines: 1_000,
  days: 30,
  bytes: 4 << 20,
  /** Characters of a program that are kept, and how many of the newest programs keep them. */
  code: 8_000,
  programs: 60,
});
const DAY = 86_400_000;
const FILE_LIMIT = 16 << 20;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const OUTCOMES = new Set(["sent", "done", "error", "unanswered", "paused"]);

/**
 * Without `count` of its oldest lines, but for the ones that must stay in sight: what can't be undone, or isn't known to have gone
 * well. Fewer go when there aren't enough others.
 */
export function withoutOldest<Line extends Pick<StoredLine, "way"> & { outcome: string }>(
  lines: readonly Line[],
  count: number,
): { kept: Line[]; dropped: Line[] } {
  const dropped = new Set(
    lines.filter((line) => line.way !== "none" && line.outcome === "done").slice(0, Math.max(0, count)),
  );
  return { kept: lines.filter((line) => !dropped.has(line)), dropped: [...dropped] };
}

type Book = { lines: StoredLine[]; lostAt: string | null; cutAt: string | null };

const time = (value: unknown) => (typeof value === "string" ? value : null);
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
function parseLine(value: unknown): StoredLine | null {
  if (!object(value) || !object(value.app) || !object(value.what)) return null;
  for (const key of ["id", "at", "tool", "toolTitle", "outcome", "way"])
    if (typeof value[key] !== "string") return null;
  if (typeof value.app.id !== "string" || typeof value.app.name !== "string") return null;
  if (!OUTCOMES.has(value.outcome as string) || !Number.isFinite(Date.parse(value.at as string))) return null;
  const line = value as unknown as StoredLine;
  const from = Array.isArray(value.from) ? line.from : null;
  // Kinbot stopped with the call on its way: its answer went nowhere.
  return {
    ...line,
    from,
    outcome: line.outcome === "sent" ? "unanswered" : line.outcome,
    // Nor is it known whether an undo it stopped in the middle of was done.
    ...(line.undo?.state === "doing" ? { undo: { ...line.undo, state: "unknown" } } : {}),
  };
}

export function createReceiptStore({
  dir,
  beforeWrite = () => {},
  now = Date.now,
  onChange = () => {},
  log = () => {},
}: {
  /** The keys' folder's `receipts`. */
  dir: string;
  beforeWrite?: () => void;
  now?: () => number;
  onChange?: (slug: string) => void;
  log?: (line: string) => void;
}) {
  const books = new Map<string, Promise<Book>>();
  /** The write going on for a bot, and the one that takes whatever changes meanwhile. */
  const writes = new Map<string, { now: Promise<void>; next: Promise<void> | null }>();
  const gone = new Set<string>();
  const fileOf = (slug: string) => {
    if (!SLUG.test(slug)) throw Object.assign(new Error("Invalid bot."), { status: 400 });
    return path.join(dir, `${slug}.json`);
  };

  async function read(slug: string): Promise<Book> {
    const file = fileOf(slug);
    let text: string;
    try {
      const handle = await openNoLink(file);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > FILE_LIMIT) throw new Error("it isn't what Kinbot wrote");
        text = await handle.readFile("utf8");
      } finally {
        await handle.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { lines: [], lostAt: null, cutAt: null };
      return lost(file, error as Error);
    }
    try {
      const parsed: unknown = JSON.parse(text);
      if (!object(parsed) || !Array.isArray(parsed.lines)) throw new Error("it isn't what Kinbot wrote");
      const lines = parsed.lines.flatMap((one) => parseLine(one) ?? []);
      const dropped = lines.length < parsed.lines.length;
      return {
        lines,
        lostAt: dropped ? new Date(now()).toISOString() : time(parsed.lostAt),
        cutAt: time(parsed.cutAt),
      };
    } catch (error) {
      return lost(file, error as Error);
    }
  }
  /** One that can't be read is kept aside, and the page says there was more. */
  async function lost(file: string, error: Error): Promise<Book> {
    log(`[receipts] couldn't read ${file}: ${error.message}`);
    await fs.rename(file, `${file}.unreadable-${now()}`).catch(() => {});
    return { lines: [], lostAt: new Date(now()).toISOString(), cutAt: null };
  }
  const book = (slug: string) => {
    let found = books.get(slug);
    if (!found) {
      books.set(slug, (found = read(slug)));
      // What was lost is written down, or a restart would forget it was.
      void found.then(({ lines, lostAt }) => (lostAt && !lines.length ? save(slug).catch(() => {}) : undefined));
    }
    return found;
  };

  /** Within what is kept, oldest gone first. What goes before a day has passed is said to be missing. */
  function trim(kept: Book): string {
    const text = () => JSON.stringify({ version: 1, ...kept });
    const old = now() - RECEIPT_LIMITS.days * DAY;
    kept.lines = kept.lines.filter((line) => Date.parse(line.at) > old);
    for (const line of kept.lines) if (Date.parse(line.at) < now() - 2 * DAY) delete line.back;
    let programs = 0;
    for (const line of kept.lines.toReversed())
      if (line.what.kind === "program" && line.what.code && ++programs > RECEIPT_LIMITS.programs)
        line.what = { kind: "program", code: "", cut: true };
    const drop = (count: number) => {
      const { kept: left, dropped } = withoutOldest(kept.lines, count);
      // There is a limit even for those: then the oldest of all go.
      const over = left.splice(0, count - dropped.length);
      kept.lines = left;
      const last = [...dropped, ...over]
        .map((line) => line.at)
        .toSorted()
        .at(-1);
      if (last) kept.cutAt = last;
    };
    if (kept.lines.length > RECEIPT_LIMITS.lines) drop(kept.lines.length - RECEIPT_LIMITS.lines);
    let out = text();
    while (out.length > RECEIPT_LIMITS.bytes && kept.lines.length > 1) {
      drop(Math.ceil(kept.lines.length / 10));
      out = text();
    }
    return out;
  }
  async function write(slug: string) {
    const kept = await book(slug);
    if (gone.has(slug)) return;
    beforeWrite();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await replaceFile(fileOf(slug), `${trim(kept)}\n`, 0o600);
  }
  /** Resolves once what is there now is on the disk. A disk that fails is logged; the lines stay in memory for the next write. */
  function save(slug: string): Promise<void> {
    const start = (): Promise<void> => {
      const running = write(slug).catch((error: Error) => {
        log(`[receipts] couldn't save ${slug}'s: ${error.message}`);
        throw error;
      });
      const entry = { now: running, next: null as Promise<void> | null };
      writes.set(slug, entry);
      const over = () => void (writes.get(slug) === entry && !entry.next && writes.delete(slug));
      running.then(over, over);
      return running;
    };
    const going = writes.get(slug);
    if (!going) return start();
    return (going.next ??= going.now.then(start, start));
  }

  return {
    newId: () => `rcp_${randomBytes(12).toString("hex")}`,
    /** The bot's lines, oldest first, as they are now. */
    async read(slug: string): Promise<Readonly<Book>> {
      return book(slug);
    },
    /** Every bot with a receipt. */
    async slugs(): Promise<string[]> {
      const files = await fs.readdir(dir).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
      const kept = files.flatMap((file) => (file.endsWith(".json") ? [file.slice(0, -5)] : []));
      return [...new Set([...kept.filter((slug) => SLUG.test(slug)), ...books.keys()])].filter(
        (slug) => !gone.has(slug),
      );
    },
    async add(slug: string, lines: readonly StoredLine[]): Promise<void> {
      if (!lines.length) return;
      gone.delete(slug);
      (await book(slug)).lines.push(...lines);
      onChange(slug);
      await save(slug);
    },
    /** Changes a line, or takes it away (`null`); resolves with what it is now, once saved. */
    async change(slug: string, id: string, edit: (line: StoredLine) => StoredLine | null): Promise<StoredLine | null> {
      const { lines } = await book(slug);
      const index = lines.findIndex((line) => line.id === id);
      if (index < 0) return null;
      const next = edit(lines[index]!);
      if (next) lines[index] = next;
      else lines.splice(index, 1);
      onChange(slug);
      await save(slug);
      return next;
    },
    async find(id: string): Promise<{ slug: string; line: StoredLine } | null> {
      for (const slug of await this.slugs()) {
        const line = (await book(slug)).lines.find((one) => one.id === id);
        if (line) return { slug, line };
      }
      return null;
    },
    /** A bot that goes takes its receipt with it. */
    async forget(slug: string) {
      gone.add(slug);
      await writes.get(slug)?.now.catch(() => {});
      books.delete(slug);
      await fs.rm(fileOf(slug), { force: true });
    },
  };
}
export type ReceiptStore = ReturnType<typeof createReceiptStore>;

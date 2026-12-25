// (#297) When a bot changes itself (its instructions, a skill, its name or colour), the change goes through the gateway: it
// reads what was there, writes the new text, and keeps both, so the chat can show one sentence with "What changed" and Undo.
// Undo puts the old text back only while the thing still holds what the change wrote: anything that moved it since (the person
// in the Instructions tab, the bot again, a skill deleted) makes Undo say why it can't, and nothing is written over.
//
// The record lives in the keys' folder, one file per bot, where no bot can rewrite what Undo would restore. It keeps the newest
// changes only (MAX_KEPT); an older one is no longer undoable, and its card says so.
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { plainText } from "../shared/plain-text.mts";
import { replaceFile, openNoLink } from "./safe-write.mts";

export type ChangeKind = "instructions" | "skill" | "setting";
/** `stale`: something else changed it since, so Undo would throw that away. `gone`: it was deleted since. */
export type UndoRefusal = "stale" | "gone" | "unknown" | "undone";

export type SelfChange = {
  id: string;
  kind: ChangeKind;
  /** The skill's name, the setting's name; "" for the instructions. */
  target: string;
  /** The bot's own sentence, in the person's language ("Adjusted my instructions"). */
  summary: string;
  /** What it means for the person, one line; may be "". */
  detail: string;
  at: string;
  /** The text before and after; null is "wasn't there" (a new skill) or "isn't there any more" (a removed one). */
  before: string | null;
  after: string | null;
  undoneAt?: string;
};

export type DiffLine = { op: "-" | "+"; text: string };
/** What the page gets: the record without the whole texts, and a short diff of them. */
export type ChangeView = Omit<SelfChange, "before" | "after"> & { diff: DiffLine[]; more: number };

/** Where one thing a bot can change about itself is read and written. */
export type ChangeSubject = {
  read(): Promise<string | null>;
  write(value: string | null): Promise<void>;
  /** Why this wouldn't be written, asked before anybody is shown it; null when it would. */
  problem?(value: string): Promise<string | null>;
  /** Whether every place it is kept in holds exactly this (null: none of them holds anything), when it is kept in more than one. */
  holds?(value: string | null): Promise<boolean>;
};

export const CHANGE_LIMITS = Object.freeze({ summary: 120, detail: 200, text: 20_000, kept: 40, diffLines: 8 });
/** Lines of each text a diff looks at. */
export const DIFF_LINES = 600;
const ID = /^chg_[a-f0-9]{16}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const FILE_LIMIT = 4 << 20;

const oneLine = (value: unknown, max: number) =>
  typeof value === "string" ? plainText(value).replace(/\s+/gu, " ").trim().slice(0, max) : "";

/** The bot's sentence and line, checked: a summary is required, both are one plain line. */
export function changeWords(summary: unknown, detail: unknown): { summary: string; detail: string } {
  const said = oneLine(summary, CHANGE_LIMITS.summary);
  if (!said)
    throw Object.assign(new Error("summary is required: one sentence, in the chat's language."), { status: 400 });
  return { summary: said, detail: oneLine(detail, CHANGE_LIMITS.detail) };
}

/**
 * The lines removed and added between two texts, in order, at most `limit` of them (`more` counts the rest). A plain longest
 * common subsequence over lines: the texts are a bot's instructions or one skill, a few hundred lines at most.
 */
export function shortDiff(
  before: string | null,
  after: string | null,
  limit: number = CHANGE_LIMITS.diffLines,
): { diff: DiffLine[]; more: number } {
  const a = (before ?? "").split("\n").slice(0, DIFF_LINES);
  const b = (after ?? "").split("\n").slice(0, DIFF_LINES);
  const rows = a.length + 1;
  const cols = b.length + 1;
  const table = new Uint16Array(rows * cols);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i * cols + j] =
        a[i] === b[j]
          ? table[(i + 1) * cols + j + 1]! + 1
          : Math.max(table[(i + 1) * cols + j]!, table[i * cols + j + 1]!);
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (i < a.length && (j === b.length || table[(i + 1) * cols + j]! >= table[i * cols + j + 1]!)) {
      lines.push({ op: "-", text: a[i++]! });
    } else {
      lines.push({ op: "+", text: b[j++]! });
    }
  }
  const shown = lines.filter((line) => line.text.trim() !== "");
  return { diff: shown.slice(0, limit), more: Math.max(0, shown.length - limit) };
}

export const viewOf = (change: SelfChange): ChangeView => {
  const { before, after, ...rest } = change;
  return { ...rest, ...shortDiff(before, after) };
};

const textOrNull = (x: unknown) => (x === null ? null : typeof x === "string" ? x : undefined);

function parseChange(value: unknown): SelfChange | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const before = textOrNull(v.before);
  const after = textOrNull(v.after);
  if (
    typeof v.id !== "string" ||
    !ID.test(v.id) ||
    !["instructions", "skill", "setting"].includes(v.kind as string) ||
    typeof v.target !== "string" ||
    typeof v.summary !== "string" ||
    typeof v.detail !== "string" ||
    typeof v.at !== "string" ||
    before === undefined ||
    after === undefined
  )
    return null;
  return {
    id: v.id,
    kind: v.kind as ChangeKind,
    target: v.target,
    summary: v.summary,
    detail: v.detail,
    at: v.at,
    before,
    after,
    ...(typeof v.undoneAt === "string" ? { undoneAt: v.undoneAt } : {}),
  };
}

/** A file of ours: the file itself (never through a link at its name), the user's own, closed to others. */
async function readOwn(file: string): Promise<string | null> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await openNoLink(file);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > FILE_LIMIT) return null;
    if (process.platform !== "win32" && (stat.mode & 0o077 || (process.getuid && stat.uid !== process.getuid())))
      return null;
    return await handle.readFile("utf8");
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

export function createSelfChanges({
  dir,
  beforeWrite,
  now = () => new Date(),
  newId = () => `chg_${randomBytes(8).toString("hex")}`,
}: {
  /** The keys' folder's `self-changes` folder. */
  dir: string;
  /** Checks the keys' folder before anything is written in it. */
  beforeWrite?: () => void;
  now?: () => Date;
  newId?: () => string;
}) {
  const fileOf = (slug: string) => {
    if (!SLUG.test(slug)) throw Object.assign(new Error("Invalid bot."), { status: 400 });
    return path.join(dir, `${slug}.json`);
  };
  // One change at a time per bot: a read, a write and the record are one step.
  const queues = new Map<string, Promise<unknown>>();
  const serial = <T,>(slug: string, work: () => Promise<T>): Promise<T> => {
    const next = (queues.get(slug) ?? Promise.resolve()).then(work, work);
    queues.set(
      slug,
      next.catch(() => {}),
    );
    return next;
  };

  async function load(slug: string): Promise<SelfChange[]> {
    const text = await readOwn(fileOf(slug));
    if (text === null) return [];
    try {
      const parsed = JSON.parse(text) as { changes?: unknown };
      return Array.isArray(parsed.changes) ? parsed.changes.flatMap((x) => parseChange(x) ?? []) : [];
    } catch {
      return [];
    }
  }
  async function save(slug: string, changes: SelfChange[]) {
    beforeWrite?.();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await replaceFile(
      fileOf(slug),
      `${JSON.stringify({ version: 1, changes: changes.slice(-CHANGE_LIMITS.kept) })}\n`,
      0o600,
    );
  }

  return {
    /** The bot's changes, newest last. */
    list: async (slug: string): Promise<ChangeView[]> => (await load(slug)).map(viewOf),

    /** Reads what is there, writes `next`, and keeps both. Writing what is already there is no change and records nothing. */
    apply: (
      slug: string,
      change: { kind: ChangeKind; target: string; summary: string; detail: string },
      subject: ChangeSubject,
      next: string | null,
    ): Promise<SelfChange | null> =>
      serial(slug, async () => {
        if (next !== null && next.length > CHANGE_LIMITS.text)
          throw Object.assign(new Error(`At most ${CHANGE_LIMITS.text} characters.`), { status: 400 });
        const before = await subject.read();
        if (before === next) return null;
        await subject.write(next);
        // What the subject keeps can differ from what was sent (trimmed, a newline added): Undo compares with what is there.
        const after = await subject.read();
        if (after === before) return null;
        const record: SelfChange = { id: newId(), at: now().toISOString(), ...change, before, after };
        await save(slug, [...(await load(slug)), record]);
        return record;
      }),

    /** Puts back what was there before `id`, if the thing still holds what `id` wrote. */
    undo: (
      slug: string,
      id: string,
      subjectOf: (change: SelfChange) => ChangeSubject,
    ): Promise<{ ok: true; change: ChangeView } | { ok: false; reason: UndoRefusal; change?: ChangeView }> =>
      serial(slug, async () => {
        const changes = await load(slug);
        const found = changes.find((change) => change.id === id);
        if (!found) return { ok: false, reason: "unknown" };
        if (found.undoneAt) return { ok: false, reason: "undone", change: viewOf(found) };
        const subject = subjectOf(found);
        const current = await subject.read();
        // A skill is in two folders: one of them changed alone is a change since, too.
        if (current !== found.after || !((await subject.holds?.(found.after)) ?? true))
          return { ok: false, reason: current === null ? "gone" : "stale", change: viewOf(found) };
        await subject.write(found.before);
        const undone = { ...found, undoneAt: now().toISOString() };
        await save(
          slug,
          changes.map((change) => (change.id === id ? undone : change)),
        );
        return { ok: true, change: viewOf(undone) };
      }),
  };
}
export type SelfChanges = ReturnType<typeof createSelfChanges>;

/** A skill's name as the bot gives it: a folder name, lower case. */
export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** What a bot may set about itself in `.bot/bot.json` (#197 keeps the model and app approvals out of its reach). */
export const BOT_SETTINGS = ["name", "label", "color"] as const;
export type BotSetting = (typeof BOT_SETTINGS)[number];
export const isBotSetting = (value: unknown): value is BotSetting => BOT_SETTINGS.includes(value as BotSetting);

// Home's "To read" (#292): the results of routine runs nobody has opened yet. The gateway keeps them (`GET /api/to-read`, server/to-read.mts)
// and says when they change (`to-read` on /api/events); this file reads them, tells which card each result is drawn as, and sends
// "read". The chat keeps the history: reading here never deletes anything.
import { create } from "zustand";
import { apiRequest } from "../api";

export type ToReadItem = {
  id: string;
  taskId: string;
  title: string;
  bot: string;
  threadId: string;
  runId: string;
  at: string;
  text: string;
};

type Store = { items: ToReadItem[]; loaded: boolean };
export const useToRead = create<Store>(() => ({ items: [], loaded: false }));

/** A result as far as the page trusts it: a string for each part, no more than a page of them. */
export function parseToRead(raw: unknown): ToReadItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 50).flatMap((item): ToReadItem[] => {
    const v = item as Record<string, unknown> | null;
    if (!v || typeof v !== "object") return [];
    const ok = ["id", "taskId", "title", "bot", "threadId", "runId", "at", "text"].every(
      (key) => typeof v[key] === "string",
    );
    return ok && Number.isFinite(Date.parse(v.at as string)) ? [v as unknown as ToReadItem] : [];
  });
}

let loading: Promise<void> | null = null;
let again = false;

/** `GET /api/to-read`. Asked while it is on its way, it asks once more after: nothing is lost, nothing stacks. */
export function loadToRead(): Promise<void> {
  if (loading) {
    again = true;
    return loading;
  }
  loading = apiRequest<{ items?: unknown }>("/api/to-read", { cache: "no-store" })
    .then(({ items }) => useToRead.setState({ items: parseToRead(items), loaded: true }))
    // A gateway without the route has nothing to read: the block simply isn't there.
    .catch(() => {
      if (!useToRead.getState().loaded) useToRead.setState({ loaded: true });
    })
    .finally(() => {
      loading = null;
      if (again) {
        again = false;
        void loadToRead();
      }
    });
  return loading;
}

/** The gateway says a result came or was read (here, on another tab or device). */
export function receiveToRead() {
  void loadToRead();
}

/** Reads these results, or all. They leave the list at once; a refusal puts them back. */
export async function markToRead(ids: readonly string[] | "all"): Promise<void> {
  const before = useToRead.getState().items;
  const gone = (item: ToReadItem) => ids === "all" || ids.includes(item.id);
  useToRead.setState({ items: before.filter((item) => !gone(item)) });
  try {
    const { items } = await apiRequest<{ items?: unknown }>("/api/to-read/read", {
      method: "POST",
      body: JSON.stringify(ids === "all" ? { all: true } : { ids }),
    });
    useToRead.setState({ items: parseToRead(items), loaded: true });
  } catch (error) {
    // Put back only what is not there now: a result that arrived meanwhile stays.
    useToRead.setState((state) => ({
      items: [
        ...state.items,
        ...before.filter((item) => gone(item) && !state.items.some((now) => now.id === item.id)),
      ].toSorted((a, b) => b.at.localeCompare(a.at)),
    }));
    throw error;
  }
}

/** A deleted chat has nothing left to read: its results are read. */
export async function dropToReadOf(threadId: string): Promise<void> {
  const ids = useToRead
    .getState()
    .items.filter((item) => item.threadId === threadId)
    .map((item) => item.id);
  if (ids.length) await markToRead(ids).catch(() => {});
}

// ---------- which card a result is ----------

export type ToReadRow = { label: string; value: string; note?: string };
export type ToReadCard =
  | { kind: "text"; text: string }
  | { kind: "table"; rows: ToReadRow[] }
  | { kind: "figure"; figure: string; aside?: string; text: string };

/** What most cards show: no more than this many table rows. */
export const TABLE_ROWS = 4;

/** Markdown as it reads: no heading marks, emphasis, links or list bullets, and one space between words. */
export function plain(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n?/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|`|~~)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const unmark = (cell: string) => cell.replace(/(\*\*|__|`)/g, "").trim();
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map(unmark);
const SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** The first table of a result as rows of label, value and (when there is a third column) a note; null when there is none. */
export function tableRows(markdown: string): ToReadRow[] | null {
  const lines = markdown.split("\n");
  for (let index = 0; index < lines.length - 1; index++) {
    if (!lines[index]!.includes("|") || !SEPARATOR.test(lines[index + 1] ?? "")) continue;
    const rows: ToReadRow[] = [];
    for (let at = index + 2; at < lines.length && lines[at]!.includes("|"); at++) {
      const [label, value, note] = cells(lines[at]!);
      if (label && value) rows.push({ label, value, ...(note ? { note } : {}) });
    }
    return rows.length ? rows.slice(0, TABLE_ROWS) : null;
  }
  return null;
}

/** "R$ 1.899", "84%", "12,5 kg": a figure and nothing else, at the head of a result. */
const FIGURE = /^((?:[A-Z]{1,3}\$|[€£$¥])\s?\d[\d.,]*|\d[\d.,]*\s?(?:%|[a-zA-Zµ]{1,4})?)(?:\s+(.{1,28}))?$/u;

/** A result drawn as a card: a table as its rows, a first line that is a figure as the figure, anything else as its words. */
export function cardOf(markdown: string): ToReadCard {
  const rows = tableRows(markdown);
  if (rows) return { kind: "table", rows };
  const lines = markdown.split("\n");
  const first = lines.findIndex((line) => line.trim());
  if (first >= 0) {
    const head = unmark(lines[first]!.replace(/^\s{0,3}#{1,6}\s+/, ""));
    const match = head.length <= 40 ? FIGURE.exec(head) : null;
    if (match) {
      const text = plain(lines.slice(first + 1).join("\n"));
      if (text)
        return { kind: "figure", figure: match[1]!.trim(), ...(match[2] ? { aside: match[2].trim() } : {}), text };
    }
  }
  return { kind: "text", text: plain(markdown) };
}

/** How many cards the block shows before "N more to read": a row of them, two on a phone. */
export const shownCards = (narrow: boolean) => (narrow ? 2 : 3);

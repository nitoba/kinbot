// The receipt of what the bots did in apps without asking (server/receipts.mts), as the page has it: by the place it is asked for (a
// chat, a room, a bot's day), read again when the gateway says something changed. What a press answered shows everywhere at once.
import { useEffect } from "react";
import { create } from "zustand";
import type { ReceiptAnswer, ReceiptLine, UndoRefusal } from "../../../../shared/receipt.mts";
import { apiRequest } from "../api";

export type ReceiptScope = { thread: string } | { room: string } | { bot: string; since: string };
export type ReceiptBook = ReceiptAnswer & {
  /** How far this device's clock is from the server's, in ms. */
  skew: number;
};
const REFUSALS = new Set<string>([
  "gone",
  "late",
  "signed-out",
  "other-account",
  "account-level",
  "app-level",
  "cant",
  "unreachable",
] satisfies UndoRefusal[]);
/** `unsent`: this device had no connection, so nothing went. `unsure`: no answer came, and the press may have counted. */
export type PressFailed = UndoRefusal | "unsent" | "unsure";
type Store = {
  books: Record<string, ReceiptBook | "failed">;
  /** Lines being undone from this page, and why the last press of one didn't go. */
  pressing: Record<string, true>;
  refused: Record<string, PressFailed>;
};
export const useReceiptStore = create<Store>(() => ({ books: {}, pressing: {}, refused: {} }));

const keyOf = (scope: ReceiptScope) => new URLSearchParams(scope as Record<string, string>).toString();
const loading = new Map<string, { again: boolean }>();
/** How many pieces on screen look at each place: only those are read again. */
const watched = new Map<string, number>();

async function load(key: string) {
  const going = loading.get(key);
  // Asked while one is on its way: what it brings may be from before the change.
  if (going) return void (going.again = true);
  const entry = { again: false };
  loading.set(key, entry);
  try {
    const answer = await apiRequest<ReceiptAnswer>(`/api/receipts?${key}`, { cache: "no-store" });
    if (Array.isArray(answer.lines)) {
      const book = { ...answer, skew: Date.parse(answer.now) - Date.now() };
      useReceiptStore.setState((state) => ({ books: { ...state.books, [key]: book } }));
    }
  } catch {
    // What is on screen stays; with nothing there, that it couldn't be read is said where it matters (the day).
    useReceiptStore.setState((state) =>
      state.books[key] ? state : { books: { ...state.books, [key]: "failed" as const } },
    );
  } finally {
    loading.delete(key);
    if (entry.again) void load(key);
  }
}

let soon: ReturnType<typeof setTimeout> | null = null;
/** Something changed in a receipt (a call going by changes one several times in a moment). */
export function receiveReceipts() {
  soon ??= setTimeout(() => {
    soon = null;
    for (const key of watched.keys()) void load(key);
  }, 250);
}

export function useReceipts(scope: ReceiptScope | null): ReceiptBook | "failed" | undefined {
  const key = scope && keyOf(scope);
  useEffect(() => {
    if (!key) return;
    // The first piece on screen reads it; the others, one per entry of a chat, look at the same.
    if (!watched.has(key)) void load(key);
    watched.set(key, (watched.get(key) ?? 0) + 1);
    return () => {
      const left = (watched.get(key) ?? 1) - 1;
      if (left) watched.set(key, left);
      else watched.delete(key);
    };
  }, [key]);
  return useReceiptStore((state) => (key ? state.books[key] : undefined));
}

/** The line as it is now, in every place that shows it. */
function put(line: ReceiptLine) {
  useReceiptStore.setState(({ books }) => ({
    books: Object.fromEntries(
      Object.entries(books).map(([key, book]) => [
        key,
        book === "failed" || !book.lines.some((one) => one.id === line.id)
          ? book
          : { ...book, lines: book.lines.map((one) => (one.id === line.id ? line : one)) },
      ]),
    ),
  }));
}
const mark = (id: string, pressing: boolean, refused: PressFailed | null) =>
  useReceiptStore.setState((state) => {
    const { [id]: _was, ...others } = state.pressing;
    const { [id]: _why, ...reasons } = state.refused;
    return {
      pressing: pressing ? { ...others, [id]: true } : others,
      refused: refused ? { ...reasons, [id]: refused } : reasons,
    };
  });

/** Undo, once: `seen` when the person was told it changed since and wants it all the same. */
export async function undoLine(id: string, seen?: string): Promise<void> {
  if (useReceiptStore.getState().pressing[id]) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return mark(id, false, "unsent");
  mark(id, true, null);
  try {
    const { line } = await apiRequest<{ line: ReceiptLine }>(`/api/receipts/${id}/undo`, {
      method: "POST",
      body: JSON.stringify(seen ? { seen } : {}),
    });
    if (line) put(line);
    mark(id, false, null);
  } catch (error) {
    const code = (error as { code?: string }).code;
    // The line may be another by now. With no answer of the gateway's the press may even have counted: it is read again, and never
    // pressed again by itself.
    receiveReceipts();
    mark(id, false, REFUSALS.has(code ?? "") ? (code as UndoRefusal) : "unsure");
  }
}
export const clearRefusal = (id: string) => mark(id, false, null);

/** Says the bot was asked to undo it, once the message went. */
export async function markAsked(id: string): Promise<void> {
  const { line } = await apiRequest<{ line: ReceiptLine }>(`/api/receipts/${id}/asked`, { method: "POST", body: "{}" });
  if (line) put(line);
}

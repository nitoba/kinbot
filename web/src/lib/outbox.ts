// Persistent offline send outbox so messages queued offline flush automatically on reconnect.
import type { Attachment } from "../store/context";
import { t } from "./i18n.ts";

export type OutboxEntry = {
  id: string;
  threadId: string;
  text: string;
  attachments: Attachment[];
  fresh: boolean;
};

const OUTBOX_KEY = "kinbot.outbox.v1";

function readOutbox(): OutboxEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(OUTBOX_KEY) ?? "[]");
    return Array.isArray(raw)
      ? raw.filter((e): e is OutboxEntry => Boolean(e && typeof e.id === "string" && typeof e.threadId === "string"))
      : [];
  } catch {
    return [];
  }
}

function writeOutbox(entries: OutboxEntry[]) {
  if (entries.length === 0) localStorage.removeItem(OUTBOX_KEY);
  else localStorage.setItem(OUTBOX_KEY, JSON.stringify(entries));
}

// The conversation shows what waits for the connection ("Queued · sends when T3 is back"), so a change is announced.
const outboxListeners = new Set<() => void>();
export const onOutboxChange = (fn: () => void) => (outboxListeners.add(fn), () => void outboxListeners.delete(fn));
const outboxChanged = () => {
  for (const fn of outboxListeners) fn();
};
/** The messages of one conversation waiting to be sent, oldest first. */
export const outboxFor = (threadId: string) => readOutbox().filter((entry) => entry.threadId === threadId);
/** How many messages wait for the connection, every conversation's (Home's "3 messages waiting", #291). */
export const outboxCount = () => readOutbox().length;

export function queueOutboxMessage(entry: OutboxEntry) {
  const list = readOutbox().filter((queued) => queued.id !== entry.id);
  list.push(entry);
  try {
    writeOutbox(list);
  } catch {
    throw new Error(t("sm.outboxFailed"));
  }
  outboxChanged();
}

export function clearOutbox() {
  try {
    writeOutbox([]);
  } catch {
    /* Storage may be unavailable. */
  }
  outboxChanged();
}

let flushing: Promise<number> | undefined;
// `holds` says an error holds back only its own thread's entries; any other error still stops the pass.
export function flushOutbox(
  dispatch: (entry: OutboxEntry) => Promise<void>,
  holds?: (error: unknown) => boolean,
): Promise<number> {
  return (flushing ??= drainOutbox(dispatch, holds).finally(() => {
    flushing = undefined;
  }));
}

async function drainOutbox(
  dispatch: (entry: OutboxEntry) => Promise<void>,
  holds?: (error: unknown) => boolean,
): Promise<number> {
  let sent = 0;
  const held = new Set<string>(); // Threads whose first entry is held: their later entries wait too (order per thread), the rest go on
  for (
    let entry = readOutbox().find((queued) => !held.has(queued.threadId));
    entry;
    entry = readOutbox().find((queued) => !held.has(queued.threadId))
  ) {
    const id = entry.id;
    try {
      await dispatch(entry);
      // Re-read after the await so a new message queued during dispatch is preserved.
      writeOutbox(readOutbox().filter((queued) => queued.id !== id));
      outboxChanged();
      sent++;
    } catch (error) {
      if (!holds?.(error)) break;
      held.add(entry.threadId);
    }
  }
  return sent;
}

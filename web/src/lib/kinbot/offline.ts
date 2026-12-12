// What the conversation says while T3 can't be reached (frame 01 · Offline): since when, and the messages that wait.
// The app has the offline flag and the outbox; "since" is when this page first noticed, which is all it can know.
import { useSyncExternalStore } from "react";
import { onOutboxChange, outboxCount, outboxFor, type OutboxEntry } from "../outbox";
import { useApp } from "../../store";

let since: number | null = useApp.getState().offline ? Date.now() : null;
const listeners = new Set<() => void>();
useApp.subscribe((state, previous) => {
  if (state.offline === previous.offline) return;
  since = state.offline ? Date.now() : null;
  for (const listener of listeners) listener();
});

/** When the page went offline, or null while it is online. */
export function useOfflineSince(): number | null {
  return useSyncExternalStore(
    (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
    () => since,
    () => since,
  );
}

// The queue is read again only after it changed (here, or in another tab), never on a render.
let version = 0;
const bump = () => void (version += 1);
onOutboxChange(bump);
const cache = new Map<string, { version: number; key: string; entries: readonly OutboxEntry[] }>();

function subscribe(listener: () => void) {
  const off = onOutboxChange(listener);
  const fromOtherTab = () => {
    bump();
    listener();
  };
  window.addEventListener("storage", fromOtherTab);
  return () => {
    off();
    window.removeEventListener("storage", fromOtherTab);
  };
}

/** The messages of this conversation waiting for the connection. The same array until the queue changes. */
export function useOutbox(threadId: string | null | undefined): readonly OutboxEntry[] {
  const read = () => {
    if (!threadId) return NONE;
    const held = cache.get(threadId);
    if (held?.version === version) return held.entries;
    const entries = outboxFor(threadId);
    const key = entries.map((entry) => entry.id).join(",");
    const kept = held && held.key === key ? held.entries : entries;
    cache.set(threadId, { version, key, entries: kept });
    return kept;
  };
  return useSyncExternalStore(subscribe, read, read);
}
const NONE: readonly OutboxEntry[] = [];

/** (#291) How many messages wait for the connection in every conversation. */
export function useOutboxTotal(): number {
  return useSyncExternalStore(subscribe, outboxCount, outboxCount);
}

export const queuedLabel = (count: number) => `${count} ${count === 1 ? "message" : "messages"} queued`;

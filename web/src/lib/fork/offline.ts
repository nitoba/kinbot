// fork: what the conversation says while T3 can't be reached (frame 01 · Offline): since when, and the messages that wait.
// The app has the offline flag and the outbox; "since" is when this page first noticed, which is all it can know.
import { useSyncExternalStore } from "react";
import { onOutboxChange, outboxFor, type OutboxEntry } from "../outbox";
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

const cache = new Map<string, { key: string; entries: OutboxEntry[] }>();

/** The messages of this conversation waiting for the connection. The same array until the queue changes. */
export function useOutbox(threadId: string | null | undefined): readonly OutboxEntry[] {
  const read = () => {
    if (!threadId) return NONE;
    const entries = outboxFor(threadId);
    const key = entries.map((entry) => entry.id).join(",");
    const held = cache.get(threadId);
    if (held && held.key === key) return held.entries;
    cache.set(threadId, { key, entries });
    return entries;
  };
  return useSyncExternalStore(onOutboxChange, read, read);
}
const NONE: readonly OutboxEntry[] = [];

export const queuedLabel = (count: number) => `${count} ${count === 1 ? "message" : "messages"} queued`;

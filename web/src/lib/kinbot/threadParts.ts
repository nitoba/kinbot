// What a screen reads from the loaded threads, without following every word they stream. `threadData` is a new map on every
// streamed frame of any thread; each thread in it is a new object only when that thread changed. So a part is read once per
// version of a thread, and a screen draws again only when the part itself is another.
import { useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useApp } from "../../store";
import type { ThreadData } from "../../store/context";
import { keepParts, sameFields, sameList } from "../sameParts";
import type { ThreadShell } from "../types";

/** `read`, worked out once for each version of a thread and shared by everyone who asks. */
export function perThread<T>(read: (data: ThreadData) => T): (data: ThreadData) => T {
  const kept = new WeakMap<ThreadData, { value: T }>();
  return (data) => {
    let held = kept.get(data);
    if (!held) kept.set(data, (held = { value: read(data) }));
    return held.value;
  };
}

/** The list drawn before when the new one holds the same. */
const keep = <T>(previous: T | undefined, next: T): T =>
  Array.isArray(previous) && Array.isArray(next) && sameList(previous, next) ? previous : next;

/** One part of every loaded thread, by thread: the same record until one of the parts is another. */
export function useEveryThread<T>(read: (data: ThreadData) => T): Record<string, T> {
  const last = useRef<{ from: Record<string, ThreadData>; parts: Record<string, T> } | null>(null);
  return useApp((state) => {
    const from = state.threadData;
    if (last.current?.from === from) return last.current.parts;
    const before = last.current?.parts;
    const parts = Object.fromEntries(
      Object.entries(from).map(([id, data]) => [id, keep(before?.[id], read(data))]),
    ) as Record<string, T>;
    last.current = { from, parts: before && sameFields(before, parts) ? before : parts };
    return last.current.parts;
  });
}

/** The shells of these threads only: another thread that starts, stops or is renamed draws nothing here. */
export function useShells(threadIds: readonly (string | null | undefined)[]): Record<string, ThreadShell> {
  return useApp(
    useShallow((state) =>
      Object.fromEntries(
        threadIds.flatMap((id) => {
          const shell = id ? state.threads[id] : undefined;
          return id && shell ? [[id, shell]] : [];
        }),
      ),
    ),
  );
}

/** Every thread a room's activity is read from: its members' and its discussions'. */
export const roomThreadIds = (
  members: readonly { threadId: string | null }[],
  discussions: readonly { members: readonly { threadId?: string | null }[] }[] = [],
) => [...members, ...discussions.flatMap((discussion) => discussion.members)].map((member) => member.threadId);

function keeper<T>(): (next: T) => T {
  let kept: T | undefined;
  return (next) => (kept = keepParts(kept, next));
}
/** What `next` holds, in the objects already drawn wherever they say the same (`keepParts`). */
export function useKept<T>(next: T): T {
  const [kept] = useState(() => keeper<T>());
  return kept(next);
}

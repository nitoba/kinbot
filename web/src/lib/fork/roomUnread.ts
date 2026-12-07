// fork: "New since 8:40 PM" in a room's timeline. The store keeps one "last seen" time per room and rewrites it on every
// open and every reply that arrives while the room is open, so the time that matters, the one from before this visit, has
// to be kept apart. The store hands it in when a room is opened (`noteSeen`, with what was there before it writes); a
// refresh of a room already open never does. The room reads it (`sinceOf`) and holds the visit open (`beginVisit` /
// `endVisit`), so opening the room again while it is on screen leaves it alone.
import { roomHasNews } from "../../../../shared/fork-room-attention.mts";

const open = new Set<string>();
const before = new Map<string, string>();
const listeners = new Set<() => void>();

/** For `useSyncExternalStore`: the room hears when the time it is waiting for arrives (history restore marks it late). */
export function subscribeSeen(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The last-seen time a room had when it was opened. An open during a visit is that visit's own, never a new "since". */
export function noteSeen(id: string, previous: string | undefined) {
  if (open.has(id) || before.get(id) === previous) return;
  if (previous) before.set(id, previous);
  else before.delete(id);
  for (const listener of listeners) listener();
}

/** The room's last-seen time before the visit now starting (null on a first visit). A read: it changes nothing. */
export const sinceOf = (id: string): string | null => before.get(id) ?? null;

/** The room is on screen: from here on, `before` stays as it was. */
export function beginVisit(id: string) {
  open.add(id);
}

export function endVisit(id: string) {
  open.delete(id);
}

/**
 * Where the divider goes: the first row that someone else wrote after `since`, as an index into `rows`. None when
 * nothing is new, and none when it would sit above the very first row: with nothing above it, it divides nothing.
 */
export function newSinceIndex(rows: readonly { kind: string; at: string }[], since: string | null): number {
  const time = since ? Date.parse(since) : NaN;
  if (Number.isNaN(time)) return -1;
  const index = rows.findIndex((row) => row.kind !== "user" && (Date.parse(row.at) || 0) > time);
  return index > 0 ? index : -1;
}

// Typed structurally, not with `RoomSummary`: importing that type would put `lib/rooms.ts` and so the API client in the tests' type-check.
/**
 * The dot on a room row: something came for the person since they last looked. A reply bots gave each other, and a chat a
 * bot opened with another, are not for them unless they speak to them (`shared/fork-room-attention.mts`).
 */
export const roomUnread = (
  room: { lastActivityAt: string | null; lastAttentionAt?: string | null },
  seen: string | undefined,
  selected: boolean,
): boolean => !selected && roomHasNews(room, seen);

// Which helper's panel is open (issue #220 part 2). One panel at a time, in this tab: the team card opens it on a helper
// (or on the list, for ten or more) and it is kept until the person closes it, moves to another conversation or the helper's
// conversation goes away. The team it belongs to is the card's own (its members, in order), so "3 of 4" always matches what the
// chat shows. A reload brings it back from this tab's session storage, as long as the conversation still has that helper.
import { useSyncExternalStore } from "react";

export type HelperPanelOpen = {
  /** The bot whose chat (or room member) it is. */
  slug: string;
  /** The conversation the helpers belong to: the one the team card is in. */
  threadId: string;
  /** The room the card is in, when it is in one: the panel then opens beside the room's channel. */
  roomId: string | null;
  /** The team card's key (its first helper's id) and its helpers, in order. */
  team: string;
  ids: string[];
  /** The helper shown; null: the list of all of them (ten or more). */
  id: string | null;
};

const KEY = "kinbot.helperPanel";

let current: HelperPanelOpen | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

function save() {
  try {
    if (current) sessionStorage.setItem(KEY, JSON.stringify(current));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Private windows and blocked storage: the panel just doesn't come back after a reload.
  }
}

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length < 200;

/** What a reload may bring back: a plain record with the fields above, nothing more. */
export function readSaved(raw: string | null): HelperPanelOpen | null {
  try {
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (typeof value !== "object" || value === null) return null;
    const { slug, threadId, roomId, team, ids, id } = value as Record<string, unknown>;
    if (!isText(slug) || !isText(threadId) || !isText(team) || !Array.isArray(ids)) return null;
    const list = ids.filter(isText).slice(0, 200);
    if (list.length === 0 || (id !== null && !isText(id))) return null;
    if (id !== null && !list.includes(id as string)) return null;
    return { slug, threadId, roomId: isText(roomId) ? roomId : null, team, ids: list, id: id as string | null };
  } catch {
    return null;
  }
}

try {
  current = readSaved(sessionStorage.getItem(KEY));
} catch {
  current = null;
}

const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

export const useHelperPanel = () =>
  useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );

export const helperPanelNow = () => current;

/** The element that opened the panel: Escape and ✕ give the focus back to it (or to the card of the helper that was shown). */
let trigger: HTMLElement | null = null;
export const helperPanelTrigger = () => trigger;

export function openHelperPanel(target: Omit<HelperPanelOpen, "id"> & { id: string | null }, from?: Element | null) {
  const same = current?.team === target.team && current.threadId === target.threadId;
  if (!same || !trigger?.isConnected) trigger = from instanceof HTMLElement ? from : null;
  current = { ...target, ids: [...target.ids] };
  save();
  emit();
}

/** Another helper of the open team (the arrows, a click in the list), or the list again with `null`. */
export function showHelper(id: string | null) {
  if (!current || current.id === id) return;
  current = { ...current, id };
  save();
  emit();
}

export function closeHelperPanel() {
  if (!current) return;
  current = null;
  save();
  emit();
}

/** The team card says who its helpers are now: the panel of that team follows (a helper that joined late gets its place). */
export function syncHelperTeam(team: string, threadId: string, ids: readonly string[]) {
  if (!current || current.team !== team || current.threadId !== threadId) return;
  if (current.ids.length === ids.length && current.ids.every((id, at) => id === ids[at])) return;
  current = { ...current, ids: [...ids] };
  save();
  emit();
}

/** The helper before and after `id` in the team, for the arrows: null at either end. */
export function neighbours(
  ids: readonly string[],
  id: string,
): { prev: string | null; next: string | null; at: number } {
  const at = ids.indexOf(id);
  if (at < 0) return { prev: null, next: null, at: -1 };
  return { prev: ids[at - 1] ?? null, next: ids[at + 1] ?? null, at };
}

/** Test seam: forget the panel and the element that opened it. */
export function resetHelperPanel() {
  current = null;
  trigger = null;
  emit();
}

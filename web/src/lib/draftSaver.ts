// A half-written message goes to localStorage a moment after the last key, not on every one: the write is synchronous and
// holds the key back. What still waits is written at once when the person leaves (blur, another room, a hidden or closed page).

const WAIT_MS = 300;
type Waiting = { write: () => void; timer: ReturnType<typeof setTimeout> };
const waiting = new Map<string, Waiting>();

/** Writes `key`'s draft in a moment; a newer one takes its place. */
export function saveDraftSoon(key: string, write: () => void) {
  clearTimeout(waiting.get(key)?.timer);
  waiting.set(key, { write, timer: setTimeout(() => flushDrafts(key), WAIT_MS) });
}

/** Writes what waits now: one draft, or all of them. */
export function flushDrafts(key?: string) {
  for (const id of key === undefined ? [...waiting.keys()] : [key]) {
    const draft = waiting.get(id);
    if (!draft) continue;
    clearTimeout(draft.timer);
    waiting.delete(id);
    draft.write();
  }
}

/** Forgets what waits without writing it: the draft was sent, or is no longer this person's to keep. */
export function dropDrafts(key?: string) {
  for (const id of key === undefined ? [...waiting.keys()] : [key]) {
    clearTimeout(waiting.get(id)?.timer);
    waiting.delete(id);
  }
}

// A phone may never send `pagehide` to a page it puts away; `hidden` comes first there.
if (typeof window !== "undefined" && typeof document !== "undefined") {
  window.addEventListener?.("pagehide", () => flushDrafts());
  document.addEventListener?.("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushDrafts();
  });
}

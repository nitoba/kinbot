// A press meant for one request must never answer the next one. When the request a card shows changes (it was answered, the
// same chat asked again, another took its place), the card under the pointer is one the person hasn't read: for a moment
// every click in it is dropped. The keys have their own wait (`APPROVAL_ARM_MS`).
import { type MouseEvent, useLayoutEffect, useRef, useState } from "react";

/** How long a card is on screen before a click in it counts: longer than a double click. */
export const CLICK_GUARD_MS = 700;

/**
 * Props for the element around the card. `key` names the request it shows; a change starts the wait again. `fromStart`:
 * the first one waits too.
 */
export function useClickGuard(key: string, fromStart = true) {
  const shown = useRef<{ key: string; since: number } | null>(null);
  useLayoutEffect(() => {
    if (shown.current?.key === key) return;
    shown.current = { key, since: shown.current || fromStart ? performance.now() : -CLICK_GUARD_MS };
  }, [key, fromStart]);
  return {
    onClickCapture: (event: MouseEvent) => {
      if (!shown.current || performance.now() - shown.current.since >= CLICK_GUARD_MS) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

/**
 * The same for a list whose rows move: when a row arrives, leaves or changes place, what is under the pointer is no
 * longer what the person aimed at. Rows added at the end move nothing. `scope` is the person's own choice of list (a
 * range, a page): a change of it is not a surprise.
 */
export function useOrderGuard(ids: readonly string[], scope = "") {
  const [seen, setSeen] = useState({ ids, scope, moves: 0 });
  const same = seen.scope === scope && ids.length === seen.ids.length && ids.every((id, at) => id === seen.ids[at]);
  if (!same) {
    const moved = seen.scope === scope && !seen.ids.every((id, at) => ids[at] === id);
    setSeen({ ids, scope, moves: seen.moves + (moved ? 1 : 0) });
  }
  return useClickGuard(String(seen.moves), false);
}

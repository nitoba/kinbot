// A press meant for one request must never answer the next one. When the request a card shows changes (it was answered, the
// same chat asked again, another took its place), the card under the pointer is one the person hasn't read: for a moment
// every click in it is dropped. The keys have their own wait (`APPROVAL_ARM_MS`).
import { type MouseEvent, useLayoutEffect, useRef } from "react";

/** How long a card is on screen before a click in it counts: longer than a double click. */
export const CLICK_GUARD_MS = 700;

/** Props for the element around the card. `key` names the request it shows; a change starts the wait again. */
export function useClickGuard(key: string) {
  const shown = useRef({ key, since: 0 });
  useLayoutEffect(() => {
    shown.current = { key, since: performance.now() };
  }, [key]);
  return {
    onClickCapture: (event: MouseEvent) => {
      if (performance.now() - shown.current.since >= CLICK_GUARD_MS) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

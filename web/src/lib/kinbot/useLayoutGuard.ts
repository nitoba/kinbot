// A card's button must never move under the pointer so that a click lands on something else (#204). A new message, a
// streaming reply or a card that just arrived moves what is on screen; for a moment after the card has moved by itself (the
// person's own scrolling doesn't count), a tap on it is dropped. A card that just appeared waits a moment too.
import { useCallback, useEffect, useRef, type RefObject } from "react";

/** Long enough for the page to settle and for a double tap to pass; short enough that nobody who read the card notices it. */
export const LAYOUT_GUARD_MS = 400;

/** Returns `armed()`: true when a tap may count now. */
export function useLayoutGuard(ref: RefObject<HTMLElement | null>, ms = LAYOUT_GUARD_MS) {
  const until = useRef(0);
  useEffect(() => {
    until.current = performance.now() + ms;
    const element = ref.current;
    if (!element) return;
    const scroller = element.closest<HTMLElement>(".chat-scroller, [data-scroller]") ?? element.parentElement;
    let top = element.getBoundingClientRect().top;
    let touched = 0;
    const moved = () => {
      const next = element.getBoundingClientRect().top;
      if (Math.abs(next - top) > 1 && performance.now() - touched > 250) until.current = performance.now() + ms;
      top = next;
    };
    const input = () => {
      touched = performance.now();
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(moved);
    const content = scroller?.firstElementChild;
    if (content) observer?.observe(content);
    scroller?.addEventListener("scroll", moved, { passive: true });
    for (const name of ["wheel", "touchstart", "touchmove", "keydown"])
      scroller?.addEventListener(name, input, { passive: true, capture: true });
    return () => {
      observer?.disconnect();
      scroller?.removeEventListener("scroll", moved);
      for (const name of ["wheel", "touchstart", "touchmove", "keydown"])
        scroller?.removeEventListener(name, input, { capture: true });
    };
  }, [ref, ms]);
  return useCallback(() => performance.now() >= until.current, []);
}

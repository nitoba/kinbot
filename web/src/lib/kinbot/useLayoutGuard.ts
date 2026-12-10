// A card's button must never move under the pointer so that a click lands on something else (#204). A new message, a
// streaming reply, the composer growing or the keyboard opening moves what is on screen; for a moment after the card has
// moved by itself (the person's own scrolling doesn't count), a tap on it is dropped. So does a card that just appeared, and
// one that just turned into something else (`phase`: a receipt, "Try again" where the main button was).
import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** Long enough for the page to settle and for a double tap to pass; short enough that nobody who read the card notices it. */
export const LAYOUT_GUARD_MS = 400;
/** A scroll this soon after the person's wheel, finger or key (or the last such scroll: a fling goes on alone) is theirs. */
const OWN_SCROLL_MS = 250;

/** `ref` goes on the element a tap can land on (whichever is drawn now); `armed()` is true when a tap may count. */
export function useLayoutGuard(phase = "", ms = LAYOUT_GUARD_MS) {
  const until = useRef(0);
  const [element, ref] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    until.current = performance.now() + ms;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- what is drawn changed: that is what starts the wait again
  }, [phase, element, ms]);
  useLayoutEffect(() => {
    if (!element) return;
    const scroller = element.closest<HTMLElement>(".chat-scroller, [data-scroller]") ?? element.parentElement;
    let top = element.getBoundingClientRect().top;
    let own = -Infinity;
    const moved = () => {
      const next = element.getBoundingClientRect().top;
      const shifted = Math.abs(next - top) > 1;
      top = next;
      return shifted;
    };
    const resized = () => {
      if (moved()) until.current = performance.now() + ms;
    };
    const scrolled = () => {
      const now = performance.now();
      if (!moved()) return;
      if (now - own < OWN_SCROLL_MS) own = now;
      else until.current = now + ms;
    };
    const scrolling = () => {
      own = performance.now();
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resized);
    // The content grows under (or over) the card; the scroller itself shrinks when the composer or the keyboard grows.
    for (const box of [scroller?.firstElementChild, scroller]) if (box) observer?.observe(box);
    scroller?.addEventListener("scroll", scrolled, { passive: true });
    for (const name of ["wheel", "touchmove", "keydown"])
      scroller?.addEventListener(name, scrolling, { passive: true, capture: true });
    return () => {
      observer?.disconnect();
      scroller?.removeEventListener("scroll", scrolled);
      for (const name of ["wheel", "touchmove", "keydown"])
        scroller?.removeEventListener(name, scrolling, { capture: true });
    };
  }, [element, ms]);
  const armed = useCallback(() => performance.now() >= until.current, []);
  return { ref, armed };
}

// Puts a floating menu in the browser's top layer (popover="manual"): no stacking context, overflow or containment of
// what it sits in (a row's light, a panel, a container query) can cover or clip it. It stays where it is in the DOM, so
// the Tab order, a theme's reach and the styles around it don't change. Where the API is missing it stays in the page.
import { useLayoutEffect, type RefObject } from "react";

/** Call it before the layout effect that measures the element: a popover that isn't shown has no size. */
export function useTopLayer(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof el.showPopover !== "function") return;
    el.setAttribute("popover", "manual");
    el.showPopover();
  }, [ref]);
}

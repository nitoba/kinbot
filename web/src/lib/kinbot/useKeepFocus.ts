// The focus stays in a panel while the person is using it. A control that goes away, is disabled or turns inert under the focus
// drops it to the page: Escape stops closing the panel and the keyboard starts over at the top. It goes to the panel itself instead.
import { useEffect, type RefObject } from "react";

export function useKeepFocus(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    let inside = panel.contains(document.activeElement);
    const onFocus = (event: FocusEvent) => (inside = panel.contains(event.target as Node));
    // A press anywhere else is the person leaving, though the page itself takes no focus.
    const onPress = (event: Event) => {
      if (!panel.contains(event.target as Node)) inside = false;
    };
    const check = () => {
      const active = document.activeElement;
      const lost =
        !active ||
        active === document.body ||
        (panel.contains(active) && active.matches(":disabled, [inert], [inert] *"));
      if (inside && lost) panel.focus({ preventScroll: true });
    };
    const observer = new window.MutationObserver(check);
    observer.observe(panel, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["disabled", "inert"],
    });
    document.addEventListener("focusin", onFocus);
    document.addEventListener("pointerdown", onPress, true);
    return () => {
      observer.disconnect();
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("pointerdown", onPress, true);
    };
  }, [ref]);
}

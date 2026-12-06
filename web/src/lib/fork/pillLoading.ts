// fork: Pill's `loading` (Guide · Interaction rules). While the label is the verb in progress ("Save" → "Saving…") the
// pill keeps the exact width of its last idle render, says it is busy, and a click does nothing: not its handler and,
// for a `type="submit"` pill, not the form's submit either. The look stays the pill's; ui.tsx drops its hover.
import { useLayoutEffect, useRef, type MouseEventHandler, type Ref } from "react";

/** The caller's own ref, of either kind, gets the button too. */
function setRef(ref: Ref<HTMLButtonElement> | undefined, element: HTMLButtonElement | null) {
  if (typeof ref === "function") ref(element);
  else if (ref) ref.current = element;
}

export function usePillLoading({
  loading,
  onClick,
  ref,
}: {
  loading?: boolean;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  ref?: Ref<HTMLButtonElement>;
}) {
  const own = useRef<HTMLButtonElement | null>(null);
  const idleWidth = useRef(0);
  const pinned = useRef(false);
  // Before paint: an idle pill is measured, a loading one gets that width (and min-width, so a flex row cannot squeeze
  // it) before its new label shows.
  useLayoutEffect(() => {
    const element = own.current;
    if (!element) return;
    if (loading) {
      if (!idleWidth.current || pinned.current) return;
      element.style.width = element.style.minWidth = `${idleWidth.current}px`;
      pinned.current = true;
      return;
    }
    if (pinned.current) element.style.width = element.style.minWidth = "";
    pinned.current = false;
    idleWidth.current = element.offsetWidth;
  });
  return {
    ref: (element: HTMLButtonElement | null) => {
      own.current = element;
      setRef(ref, element);
    },
    "aria-busy": loading || undefined,
    onClick: loading ? (event: Parameters<MouseEventHandler>[0]) => event.preventDefault() : onClick,
  };
}

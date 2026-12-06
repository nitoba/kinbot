// fork: Pill's `loading` (Guide · Interaction rules). While the label is the verb in progress ("Save" → "Saving…") the
// pill keeps the exact width of its last idle render, says it is busy, and a click does nothing: not its handler and,
// for a `type="submit"` pill, not the form's submit either. The look stays the pill's; ui.tsx drops its hover.
import { useLayoutEffect, useRef, type CSSProperties, type MouseEventHandler, type Ref } from "react";

export function usePillLoading({
  loading,
  style,
  onClick,
  ref,
}: {
  loading?: boolean;
  style?: CSSProperties;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  ref?: Ref<HTMLButtonElement>;
}) {
  const own = useRef<HTMLButtonElement | null>(null);
  const idleWidth = useRef(0);
  useLayoutEffect(() => {
    if (!loading && own.current) idleWidth.current = own.current.offsetWidth;
  });
  return {
    ref: (element: HTMLButtonElement | null) => {
      own.current = element;
      if (typeof ref === "function") ref(element);
      else if (ref) ref.current = element;
    },
    "aria-busy": loading || undefined,
    onClick: loading ? (event: Parameters<MouseEventHandler>[0]) => event.preventDefault() : onClick,
    // `min-width` too, so a flex row cannot squeeze it either.
    style: loading && idleWidth.current ? { ...style, width: idleWidth.current, minWidth: idleWidth.current } : style,
  };
}

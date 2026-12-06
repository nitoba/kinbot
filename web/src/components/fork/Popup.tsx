// fork: the one floating surface under Select, DatePicker and TimeField. It sits in <body> (a dialog or a scroll box
// never clips it), is placed from its trigger's box, opens below and flips above when there is no room, follows the
// trigger on resize and scroll, and closes on a press outside, on Escape and on Tab. The trigger keeps the keyboard
// focus unless the popup asks for it (`autoFocus`), so a dialog's focus trap never sees focus leave its panel.
import { clsx } from "clsx";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

type Placement = { left: number; top: number; minWidth: number; maxHeight: number; up: boolean };

const GAP = 6;
const MARGIN = 8;

/** Where the popup goes for a trigger box: under it, or above when the room below is too small for `want` pixels. */
export function placePopup(
  box: { left: number; right: number; top: number; bottom: number; width: number },
  size: { width: number; height: number },
  view: { width: number; height: number },
  want = 240,
): Placement {
  const below = view.height - box.bottom - GAP - MARGIN;
  const above = box.top - GAP - MARGIN;
  const up = below < Math.min(want, size.height || want) && above > below;
  const room = Math.max(120, up ? above : below);
  const width = Math.max(size.width, box.width);
  const left = Math.max(MARGIN, Math.min(box.left, view.width - width - MARGIN));
  const height = Math.min(size.height || want, room);
  return { left, top: up ? box.top - GAP - height : box.bottom + GAP, minWidth: box.width, maxHeight: room, up };
}

export function Popup({
  anchor,
  onClose,
  children,
  className,
  role,
  id,
  label,
  want,
  style,
  onKeyDown,
  autoFocus,
}: {
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  role?: string;
  id?: string;
  label?: string;
  /** The height the content would like, for the flip decision. */
  want?: number;
  style?: CSSProperties;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  /** Move the keyboard focus into the popup when it opens (a calendar); a list keeps it on the trigger. */
  autoFocus?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<Placement | null>(null);
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });

  useLayoutEffect(() => {
    const place = () => {
      const trigger = anchor.current;
      const panel = box.current;
      if (!trigger || !panel) return;
      const rect = trigger.getBoundingClientRect();
      const next = placePopup(
        rect,
        { width: panel.offsetWidth, height: panel.scrollHeight },
        { width: window.innerWidth, height: window.innerHeight },
        want,
      );
      setAt((current) =>
        current &&
        current.left === next.left &&
        current.top === next.top &&
        current.maxHeight === next.maxHeight &&
        current.minWidth === next.minWidth
          ? current
          : next,
      );
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, want]);

  useEffect(() => {
    const away = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (box.current?.contains(target) || anchor.current?.contains(target)) return;
      close.current();
    };
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [anchor]);

  useEffect(() => {
    if (autoFocus)
      box.current?.querySelector<HTMLElement>('[tabindex="0"], button:not(:disabled)')?.focus({ preventScroll: true });
  }, [autoFocus]);

  return createPortal(
    <div
      ref={box}
      id={id}
      role={role}
      aria-label={label}
      data-kin-popup={at?.up ? "up" : "down"}
      className={clsx("kin-popup pop-in fixed z-[70]", className)}
      style={{
        ...style,
        left: at?.left ?? 0,
        top: at?.top ?? 0,
        minWidth: at?.minWidth,
        maxHeight: at?.maxHeight,
        visibility: at ? undefined : "hidden",
      }}
      // The popup is in <body>, but React still bubbles its events to the trigger's ancestors: a row that opens on click must not.
      onClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close.current();
          anchor.current?.focus({ preventScroll: true });
          return;
        }
        if (event.key === "Tab") {
          close.current();
          anchor.current?.focus({ preventScroll: true });
          return;
        }
        onKeyDown?.(event);
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

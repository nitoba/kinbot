// The one floating surface under Select, DatePicker and TimeField. It sits in <body> (a dialog or a scroll box
// never clips it), is placed from its trigger's box, opens below and flips above when there is no room, follows the
// trigger on resize and scroll, and closes on a press outside, on Escape and on Tab (a dialog popup keeps Tab inside). The trigger keeps the keyboard
// focus unless the popup asks for it (`autoFocus`), so a dialog's focus trap never sees focus leave its panel.
import { pageRect, pageWindow } from "../../lib/kinbot/pageUnits";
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
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), [href], [tabindex]:not([tabindex="-1"])';

/** The trigger, or the first focusable thing in it when the anchor is a wrapper (TimeField's box). */
function focusAnchor(anchor: RefObject<HTMLElement | null>) {
  const el = anchor.current;
  const target = el?.matches(FOCUSABLE) ? el : el?.querySelector<HTMLElement>(FOCUSABLE);
  target?.focus({ preventScroll: true });
}

function focusables(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0);
}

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
      const rect = pageRect(trigger.getBoundingClientRect());
      const next = placePopup(rect, { width: panel.offsetWidth, height: panel.scrollHeight }, pageWindow(), want);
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
    // It follows its trigger while that is in sight, and goes with it: left behind it would lie over the page's head.
    const scrolled = (event: Event) => {
      const pane = event.target instanceof Element ? event.target : null;
      if (pane && anchor.current && pane.contains(anchor.current)) {
        const own = anchor.current.getBoundingClientRect();
        const view = pane.getBoundingClientRect();
        if (own.bottom < view.top || own.top > view.bottom) return close.current();
      }
      place();
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", scrolled, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", scrolled, true);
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

  // Only once placed: until then the panel is `visibility: hidden`, and a hidden element can't take the focus.
  const placed = at !== null;
  useEffect(() => {
    if (!autoFocus || !placed || !box.current) return;
    // A calendar starts on its roving day, where the arrows work; anything else on its first control.
    const start = box.current.querySelector<HTMLElement>('[role="grid"] [tabindex="0"]') ?? focusables(box.current)[0];
    start?.focus({ preventScroll: true });
  }, [autoFocus, placed]);

  return createPortal(
    <div
      ref={box}
      id={id}
      role={role}
      aria-label={label}
      data-kin-popup={at?.up ? "up" : "down"}
      data-kin-trusted="" // #118: a list that opens over the page (Never/Always, access level, settings) is a decision too
      className={clsx("kin-popup pop-in fixed z-[70]", className)}
      style={{
        ...style,
        ["--kin-popup-room" as string]: at ? `${at.maxHeight}px` : undefined,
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
          focusAnchor(anchor);
          return;
        }
        if (event.key === "Tab" && role === "dialog" && box.current) {
          // A dialog popup keeps Tab inside it (Today, Clear and the days stay reachable); Escape leaves.
          const all = focusables(box.current);
          const first = all[0];
          const last = all.at(-1);
          if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus({ preventScroll: true });
          }
          return;
        }
        if (event.key === "Tab") {
          close.current();
          focusAnchor(anchor);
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

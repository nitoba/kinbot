// A tooltip: a few words over a control whose icon alone may not say it. It shows after a moment under the pointer, at once
// on keyboard focus, and never on touch. It names nothing by itself: the control keeps its own `aria-label`.
import { cloneElement, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";

type Handlers = {
  onPointerEnter?: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerLeave?: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
  onFocus?: (event: React.FocusEvent<HTMLElement>) => void;
  onBlur?: (event: React.FocusEvent<HTMLElement>) => void;
};

const GAP = 8;

export function Tip({ text, children }: { text: ReactNode; children: ReactElement<Handlers> }) {
  const [at, setAt] = useState<{ x: number; y: number; below: boolean } | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!at) return;
    const away = () => setAt(null);
    window.addEventListener("scroll", away, true);
    window.addEventListener("keydown", away);
    return () => {
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("keydown", away);
    };
  }, [at]);
  const show = (element: HTMLElement, wait: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const box = element.getBoundingClientRect();
      const below = box.top < 56;
      const x = Math.min(window.innerWidth - 24, Math.max(24, box.left + box.width / 2));
      setAt({ x, y: below ? box.bottom + GAP : box.top - GAP, below });
    }, wait);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setAt(null);
  };
  const own = children.props;
  return (
    <>
      {cloneElement(children, {
        onPointerEnter: (event) => {
          own.onPointerEnter?.(event);
          if (event.pointerType === "mouse") show(event.currentTarget, 420);
        },
        onPointerLeave: (event) => {
          own.onPointerLeave?.(event);
          hide();
        },
        onPointerDown: (event) => {
          own.onPointerDown?.(event);
          hide();
        },
        onFocus: (event) => {
          own.onFocus?.(event);
          if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget, 0);
        },
        onBlur: (event) => {
          own.onBlur?.(event);
          hide();
        },
      })}
      {at &&
        createPortal(
          <div
            role="tooltip"
            className="kf-tip"
            style={{ left: at.x, top: at.y, translate: at.below ? "-50% 0" : "-50% -100%" }}
          >
            {text}
          </div>,
          document.body,
        )}
    </>
  );
}

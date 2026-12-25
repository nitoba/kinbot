// A tooltip: a few words over a control whose icon alone may not say it. It shows after a moment under the pointer, at once
// on keyboard focus, and never on touch. It names nothing by itself: the control keeps its own `aria-label`.
import { pageRect, pageWindow } from "../../../lib/kinbot/pageUnits";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const GAP = 8;

export function Tip({ text, children }: { text: ReactNode; children: ReactNode }) {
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
  // The wrapper has no box of its own (`contents`), so the control stays where it was: its box is the one to point at.
  const show = (wrapper: HTMLElement, wait: number) => {
    const element = wrapper.firstElementChild;
    if (!element) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const box = pageRect(element.getBoundingClientRect());
      const below = box.top < 56;
      const x = Math.min(pageWindow().width - 24, Math.max(24, box.left + box.width / 2));
      setAt({ x, y: below ? box.bottom + GAP : box.top - GAP, below });
    }, wait);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setAt(null);
  };
  return (
    <>
      <span
        className="contents"
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") show(event.currentTarget, 420);
        }}
        onPointerLeave={hide}
        onPointerDown={hide}
        onFocus={(event) => {
          if (event.target.matches(":focus-visible")) show(event.currentTarget, 0);
        }}
        onBlur={hide}
      >
        {children}
      </span>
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

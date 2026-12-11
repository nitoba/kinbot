// Every horizontal row that can be wider than its place (tabs, filters, chips, attachments): a small carousel. No
// scrollbar; a fade on the side that has more, and there a round arrow. The wheel, a mouse drag, a swipe and the arrow keys
// move it; what is chosen or focused comes into view, also when the strip opens. Looks in scroll-strip.css.
//
// The row itself is the scroller and keeps the caller's class, role and label; `outer` is the class of the box around it,
// for what places the strip in its parent (margins, flex, width).
import { clsx } from "clsx";
import { useEffect, useRef, type HTMLAttributes, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "../../icons";
import { pageLeft, revealLeft, stripEdges, wheelLeft } from "../../lib/kinbot/scrollStrip";
import "../../scroll-strip.css";

/** What marks the chosen item, in any of the ways the app's rows say it. */
const CHOSEN =
  '[aria-selected="true"], [aria-pressed="true"], [aria-checked="true"], [aria-current]:not([aria-current="false"])';
const FOCUSABLE = 'button:not(:disabled), a[href], [tabindex="0"]';
const TYPING = "input, textarea, select, [contenteditable='true']";
/** A press that moves less than this is a click. */
const DRAG_FROM = 6;

const still = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function go(row: HTMLElement, left: number, smooth = true) {
  if (typeof row.scrollTo === "function") row.scrollTo({ left, behavior: smooth && !still() ? "smooth" : "instant" });
  else row.scrollLeft = left;
}

function reveal(row: HTMLElement, item: Element, smooth = true) {
  const box = row.getBoundingClientRect();
  const at = item.getBoundingClientRect();
  const left = revealLeft(row, { left: at.left - box.left - row.clientLeft + row.scrollLeft, width: at.width });
  if (left !== row.scrollLeft) go(row, left, smooth);
}

/** The strip's direct child that holds `target`: revealing the whole tab, not the icon that was pressed in it. */
const itemOf = (row: HTMLElement, target: EventTarget | null) =>
  target instanceof Element && target !== row && row.contains(target) ? (target.closest(FOCUSABLE) ?? target) : null;

export function ScrollStrip({
  outer,
  className,
  children,
  onKeyDown,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { outer?: string; children?: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; left: number; moved: boolean } | null>(null);
  const dragged = useRef(false);

  useEffect(() => {
    const box = row.current;
    const around = frame.current;
    if (!box || !around) return;
    const measure = () => {
      const { start, end } = stripEdges(box);
      around.toggleAttribute("data-start", start);
      around.toggleAttribute("data-end", end);
      // A row's own padding may sit under its items only: the arrows follow the items.
      const item = box.firstElementChild;
      if (!item) return;
      const { top, height } = item.getBoundingClientRect();
      if (height) around.style.setProperty("--strip-mid", `${top + height / 2 - around.getBoundingClientRect().top}px`);
    };
    let chosen: Element | null = null;
    const follow = (smooth: boolean) => {
      const next = box.querySelector(CHOSEN);
      if (next && next !== chosen) reveal(box, next, smooth);
      chosen = next;
    };
    follow(false);
    measure();

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      const unit = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? box.clientWidth : 1;
      const left = wheelLeft(box, event.deltaY * unit);
      if (left === null) return;
      event.preventDefault();
      box.scrollLeft = left;
    };
    // Not React's onWheel: that one is passive, and the page behind would scroll along.
    box.addEventListener("wheel", onWheel, { passive: false });
    box.addEventListener("scroll", measure, { passive: true });
    const size = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    const watch = () => {
      size?.disconnect();
      size?.observe(box);
      for (const item of box.children) size?.observe(item);
    };
    watch();
    const changes =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver((list) => {
            if (list.some((change) => change.type === "childList")) watch();
            follow(true);
            measure();
          });
    changes?.observe(box, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-selected", "aria-pressed", "aria-checked", "aria-current"],
    });
    return () => {
      box.removeEventListener("wheel", onWheel);
      box.removeEventListener("scroll", measure);
      size?.disconnect();
      changes?.disconnect();
    };
  }, []);

  const page = (way: -1 | 1) => row.current && go(row.current, pageLeft(row.current, way));

  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    const box = row.current;
    const target = event.target;
    // A row with its own arrow keys (tabs that select as they move) has already taken the key.
    if (!box || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!(target instanceof HTMLElement) || target.matches(TYPING)) return;
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const end = event.key === "Home" ? 0 : event.key === "End" ? -1 : null;
    if (!step && end === null) return;
    const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const at = items.findIndex((item) => item === target);
    if (at < 0) return;
    event.preventDefault();
    const next = end === null ? items[at + step] : items.at(end);
    next?.focus({ preventScroll: true });
  };

  const press = (event: PointerEvent<HTMLDivElement>) => {
    dragged.current = false;
    const box = row.current;
    if (!box || event.pointerType !== "mouse" || event.button !== 0) return;
    // A menu opened from the row is its child for React, not on the page.
    if (!(event.target instanceof Node && box.contains(event.target))) return;
    if (box.scrollWidth <= box.clientWidth + 1) return;
    if (event.target instanceof Element && event.target.closest(TYPING)) return;
    drag.current = { id: event.pointerId, x: event.clientX, left: box.scrollLeft, moved: false };
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const from = drag.current;
    const box = row.current;
    if (!from || !box || from.id !== event.pointerId) return;
    const by = event.clientX - from.x;
    if (!from.moved) {
      if (Math.abs(by) < DRAG_FROM) return;
      from.moved = true;
      dragged.current = true;
      box.setPointerCapture?.(event.pointerId);
      box.dataset.dragging = "";
    }
    box.scrollLeft = from.left - by;
  };
  const release = () => {
    drag.current = null;
    if (row.current) delete row.current.dataset.dragging;
  };

  return (
    <div ref={frame} className={clsx("kin-strip", outer)}>
      <div
        {...rest}
        ref={row}
        className={clsx("kin-strip-row", className)}
        onKeyDown={keys}
        onFocusCapture={(event) => {
          const item = itemOf(event.currentTarget, event.target);
          if (item && !drag.current) reveal(event.currentTarget, item);
        }}
        onPointerDownCapture={press}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onDragStart={(event) => drag.current && event.preventDefault()}
        onClickCapture={(event) => {
          // The press that dragged the strip doesn't also choose the chip it ended on.
          if (dragged.current) {
            dragged.current = false;
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          const item = itemOf(event.currentTarget, event.target);
          if (item) reveal(event.currentTarget, item);
        }}
      >
        {children}
      </div>
      {/* For the mouse: a keyboard and a screen reader already reach every item in the row. */}
      {([-1, 1] as const).map((way) => (
        <button
          key={way}
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          className="kin-strip-arrow"
          data-way={way < 0 ? "start" : "end"}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => page(way)}
        >
          {way < 0 ? <ChevronLeftIcon size={16} /> : <ChevronRightIcon size={16} />}
        </button>
      ))}
    </div>
  );
}

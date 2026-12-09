// fork (#89): the pointer's half of dragging a bot between sidebar sections. A press on a bot's row that moves past a few
// pixels becomes a drag: a small face-and-name ghost follows the pointer (it is in <body>, because the folds clip their rows), the
// section under it lights up, the list scrolls by itself near its edges, a release over another section moves the bot there, and
// Esc, or a release anywhere else, leaves everything as it was. Only a mouse or a pen drags: a finger scrolls the list, and a
// long press there opens the same menu ("Move to") that a right-click does. The rules are lib/fork/sectionDrag.ts.
import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { DRAG_THRESHOLD, edgeScroll } from "../../lib/fork/sectionDrag";

export type SectionDrag = { slug: string; from: string | null; over: string | null };

/** The reading of the page the drag needs; the tests give their own, since a test page has no layout. */
export type DragWorld = {
  elementAt: (x: number, y: number) => Element | null;
  frame: (run: () => void) => number;
  cancelFrame: (id: number) => void;
};
const realWorld: DragWorld = {
  elementAt: (x, y) => document.elementFromPoint(x, y),
  frame: (run) => requestAnimationFrame(run),
  cancelFrame: (id) => cancelAnimationFrame(id),
};

export function useSectionDrag({
  enabled,
  onDrop,
  scroller,
  world = realWorld,
}: {
  enabled: boolean;
  /** The bot was released over a section other than its own. */
  onDrop: (slug: string, target: string) => void;
  /** The list that scrolls the rows (for the edge scroll). */
  scroller?: () => HTMLElement | null;
  world?: DragWorld;
}) {
  const [drag, setDrag] = useState<SectionDrag | null>(null);
  const press = useRef<{
    slug: string;
    from: string | null;
    x: number;
    y: number;
    active: boolean;
    over: string | null;
  } | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const swallow = useRef(false);
  const ghost = useRef<HTMLElement | null>(null);
  const at = useRef({ x: 0, y: 0 });
  // What the page last asked for, read when a press starts: `rowProps` stays the same function, so a memoised row isn't redrawn.
  const latest = useRef({ enabled, onDrop, scroller, world });
  useEffect(() => {
    latest.current = { enabled, onDrop, scroller, world };
  });

  const place = useCallback(() => {
    const el = ghost.current;
    if (el) el.style.transform = `translate(${at.current.x + 14}px, ${at.current.y + 10}px)`;
  }, []);
  /** The ghost's ref: positioned the moment it is made, before the next move. */
  const ghostRef = useCallback(
    (el: HTMLElement | null) => {
      ghost.current = el;
      place();
    },
    [place],
  );

  const finish = useCallback(() => {
    stop.current?.();
    stop.current = null;
    press.current = null;
    delete document.documentElement.dataset.kinDrag;
    setDrag(null);
  }, []);
  useEffect(() => finish, [finish]);

  const begin = useCallback(
    (event: PointerEvent<HTMLElement>, slug: string, from: string | null) => {
      const { enabled: allowed, scroller: scrollable, world: page } = latest.current;
      if (!allowed || event.button !== 0 || (event.pointerType !== "mouse" && event.pointerType !== "pen")) return;
      // The row's own buttons (Options) are pressed, not dragged by.
      if ((event.target as Element).closest("[data-no-drag]")) return;
      press.current = { slug, from, x: event.clientX, y: event.clientY, active: false, over: null };
      let frame = 0;
      const scrollLoop = () => {
        const scrolling = scrollable?.();
        if (scrolling && press.current?.active) {
          const box = scrolling.getBoundingClientRect();
          const step = edgeScroll(at.current.y, box.top, box.bottom);
          if (step) {
            scrolling.scrollTop += step;
            hit();
          }
        }
        frame = page.frame(scrollLoop);
      };
      const hit = () => {
        const current = press.current;
        if (!current?.active) return;
        const zone = page.elementAt(at.current.x, at.current.y)?.closest<HTMLElement>("[data-drop-section]");
        const over = zone?.dataset.dropSection ?? null;
        if (over !== current.over) {
          current.over = over;
          setDrag({ slug: current.slug, from: current.from, over });
        }
      };
      const move = (e: globalThis.PointerEvent) => {
        const current = press.current;
        if (!current) return;
        at.current = { x: e.clientX, y: e.clientY };
        if (!current.active) {
          if (Math.hypot(e.clientX - current.x, e.clientY - current.y) < DRAG_THRESHOLD) return;
          current.active = true;
          document.documentElement.dataset.kinDrag = "";
          setDrag({ slug: current.slug, from: current.from, over: null });
          frame = page.frame(scrollLoop);
        }
        place();
        hit();
      };
      const release = (e: globalThis.PointerEvent) => {
        const current = press.current;
        if (!current) return;
        at.current = { x: e.clientX, y: e.clientY };
        const dropped = current.active;
        if (dropped) hit();
        const target = current.active ? press.current?.over : null;
        // The click that follows a release over the row it started from is not a choice of that bot.
        if (dropped) {
          swallow.current = true;
          setTimeout(() => (swallow.current = false), 0);
        }
        finish();
        if (dropped && target && target !== current.from) latest.current.onDrop(current.slug, target);
      };
      const abort = () => {
        if (press.current?.active) {
          swallow.current = true;
          setTimeout(() => (swallow.current = false), 0);
        }
        finish();
      };
      const key = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault();
          abort();
        }
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", release);
      window.addEventListener("pointercancel", abort);
      window.addEventListener("keydown", key, true);
      window.addEventListener("blur", abort);
      stop.current = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", release);
        window.removeEventListener("pointercancel", abort);
        window.removeEventListener("keydown", key, true);
        window.removeEventListener("blur", abort);
        page.cancelFrame(frame);
      };
    },
    [finish, place],
  );

  /** What a bot's row carries. `from` is the group the row is shown in (null while pinned). */
  const rowProps = useCallback(
    (slug: string, from: string | null) => ({
      onPointerDown: (event: PointerEvent<HTMLElement>) => begin(event, slug, from),
      onClickCapture: (event: MouseEvent<HTMLElement>) => {
        if (!swallow.current) return;
        event.preventDefault();
        event.stopPropagation();
      },
      // A face is a picture the browser would otherwise start its own drag with.
      onDragStart: (event: { preventDefault: () => void }) => event.preventDefault(),
    }),
    [begin],
  );

  return { drag, ghostRef, rowProps };
}

/** The nearest ancestor that scrolls vertically: the list the rows are in. */
export function scrollParent(from: Element | null): HTMLElement | null {
  for (let node = from?.parentElement ?? null; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return null;
}

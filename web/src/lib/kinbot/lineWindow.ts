// The lines of a conversation that are on the page: a room's, a topic's and a bot's chat's, all three by this. It opens on the
// latest ones and puts the ones before them in over the reader's head, a few at a time and long before they are reached, so going
// up never waits and no frame is late. A line far from the screen stays on the page and costs nothing (`data-far`, lines.css): find
// in page, a selection and a screen reader still reach it, and it keeps the height it had.
// Who stays at the latest message is each conversation's own rule (roomWindow.ts, chatScroll.ts).
import {
  createElement,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { useStableCallback } from "../useStableCallback";
import { entersQuietly, withoutEntrance } from "./enter";
import { holdPlace, type Hold } from "./holdPlace";

/** How many lines a conversation opens on, and "Load earlier messages" adds. */
export const LINES = 20;
/** Screens of lines kept ready over the reader, and how few are left when it can't wait for the page to be idle. */
const READY = 8;
const SOON = 3;
/** Further than this, in screens, a line is not drawn. */
const FAR = 2;

type Line = { id: string; at?: string };
/** Where the lines on the page begin: at `from`, for someone reading older ones, or `count` before the end. */
export type LineView = { from: Line | null; count: number };
export const latestLines = (): LineView => ({ from: null, count: LINES });

const setView = (view: LineView, begins: LineView) => void Object.assign(view, begins);

/** Places made at once for lines that aren't on the page yet. */
const PLACES = 200;

const moment = (line: Line) => (line.at ? Date.parse(line.at) || 0 : 0);

/** The first line on the page. One that is gone gives its place to the next by time. */
export function windowStart(lines: readonly Line[], { from, count }: LineView): number {
  const counted = Math.max(0, lines.length - count);
  if (!from) return counted;
  let at = lines.findIndex((line) => line.id === from.id);
  if (at < 0 && from.at) at = lines.findIndex((line) => moment(line) >= moment(from));
  return at < 0 ? counted : Math.min(at, Math.max(0, lines.length - LINES));
}

function setFar(line: Element, far: boolean) {
  if (line.hasAttribute("data-far") === far) return;
  line.toggleAttribute("data-far", far);
  line.dispatchEvent(new Event("kin-far"));
}
/** This is in a line far from the screen, for what is not worth keeping there. What takes its place has the same height. */
export function useFar(ref: RefObject<Element | null>): boolean {
  const line = () => ref.current?.closest(".kin-line") ?? null;
  return useSyncExternalStore(
    (changed) => {
      const mine = line();
      mine?.addEventListener("kin-far", changed);
      return () => mine?.removeEventListener("kin-far", changed);
    },
    () => line()?.hasAttribute("data-far") === true,
    () => false,
  );
}

const now = () => performance.now();
/** After the next frame is on the screen: what runs then has the most time before the one after it. */
function afterFrame(run: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const frame = requestAnimationFrame(() => (timer = setTimeout(run)));
  return () => (cancelAnimationFrame(frame), clearTimeout(timer));
}
function afterTask(run: () => void, ms = 0) {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}
function whenIdle(run: () => void) {
  if (typeof requestIdleCallback !== "function") return afterTask(run, 60);
  const idle = requestIdleCallback(run, { timeout: 400 });
  return () => cancelIdleCallback(idle);
}

export function useLineWindow<L extends Line>({
  view,
  lines,
  ready,
  scroller,
  atLatest,
  waits,
}: {
  /** Kept by whoever owns the conversation, and changed here: another one is another conversation. */
  view: LineView;
  lines: readonly L[];
  /** Every line has come: until then the ones on the page are counted from the end, and none is added by itself. */
  ready: boolean;
  scroller: RefObject<HTMLElement | null>;
  /** The person is at the latest message, and stays there as others come. */
  atLatest: () => boolean;
  /** None is added while the conversation is being put back where the person left it. */
  waits?: () => boolean;
}) {
  const [, draw] = useState(0);
  const nowAtLatest = useStableCallback(atLatest); // the scroller outlives the chat it shows
  const start = windowStart(lines, view);
  const shown = useMemo(() => lines.slice(start), [lines, start]);
  /**
   * Puts the elements of the lines shown on the page, each in a place of its own that was there before it, empty. Among others, a new
   * one would make the browser style them all again: any `a + b` in the style sheets might be about them.
   */
  const drawn = (elements: readonly ReactElement[]) => {
    const first = start && Math.floor((start - 1) / PLACES) * PLACES;
    return lines
      .slice(first)
      .map((line, at) =>
        createElement("div", { key: line.id, className: "contents" }, elements[first + at - start] ?? null),
      );
  };

  /** The lines from `index` on. At the latest message they are a number, so the oldest leaves as another comes. */
  const openFrom = (index: number) => {
    const line = lines[Math.max(0, index)];
    setView(view, {
      from: !line || !ready || atLatest() ? null : { id: line.id, at: line.at },
      count: Math.max(LINES, lines.length - Math.max(0, index)),
    });
  };
  const lastMove = useRef(-Infinity);
  const hold = useRef<Hold | null>(null);
  const observer = useRef<IntersectionObserver | null>(null);
  const onPage = useRef(new Set<Element>());
  const cancel = useRef<(() => void) | null>(null);
  /** How many lines a step adds: as many as fit in a frame. */
  const step = useRef(1);
  /** A line someone asked to go to, which may be far up. */
  const goal = useRef<string | null>(null);

  const need = (): "now" | "soon" | "later" | null => {
    const element = scroller.current;
    const wanted = goal.current ? lines.findIndex((line) => line.id === goal.current) : -1;
    if (wanted < 0 || wanted >= start) goal.current = null;
    if (!element || !start) return null;
    if (goal.current) return "now";
    if (!ready || !element.clientHeight || waits?.()) return null;
    const over = element.scrollTop / element.clientHeight;
    return over < SOON ? "soon" : over < READY ? "later" : null;
  };
  const again = useRef(() => {});
  const add = useStableCallback(() => {
    cancel.current = null;
    const why = need();
    if (!why) return;
    // Where the page holds the place by itself (Safari), doing it stops a scroll that is still going: only when it can't wait.
    if (why === "later" && !hold.current?.native && now() - lastMove.current < 200) return again.current();
    const from = now();
    openFrom(start - step.current);
    hold.current?.before();
    withoutEntrance(() => flushSync(() => draw((count) => count + 1)));
    // Laying them out takes about as long again, in the next frame.
    const took = now() - from;
    const most = why === "now" ? 24 : 8;
    if (took > most) step.current = Math.max(1, step.current >> 1);
    else if (took < most / 3) step.current = Math.min(LINES, step.current * 2);
    again.current();
  });
  /** Reads where the person is once the page is drawn: read before that, the page would be laid out for it. */
  const look = useStableCallback(() => {
    // Someone waits for a line far up: one step right after the other, and the browser draws in between.
    const soon = goal.current ? afterTask : afterFrame;
    cancel.current ??= soon(() => {
      cancel.current = null;
      if (need() === "later") cancel.current = whenIdle(add);
      else add();
    });
  });
  useLayoutEffect(() => {
    again.current = look;
  }, [look]);
  // oxlint-disable-next-line react/exhaustive-effect-dependencies -- whenever what there is to add changes
  useEffect(() => look(), [look, view, start, lines.length, ready]);
  // oxlint-disable-next-line react/exhaustive-effect-dependencies -- one conversation's line is not another's
  useEffect(() => () => void (goal.current = null), [view]);

  /** Said when the person scrolled: leaving the latest message, the oldest line on the page stays. */
  const moved = () => {
    lastMove.current = now();
    if (ready && !!view.from === atLatest()) openFrom(start);
    look();
  };

  /** Brings a line that may be further up than the ones on the page. */
  const reach = (id: string) => {
    if (goal.current === id) return;
    goal.current = id;
    cancel.current?.();
    cancel.current = null;
    look();
  };
  const loadEarlier = () => {
    const line = lines[Math.max(0, start - LINES)];
    if (line) reach(line.id);
  };

  // What is far is not drawn, and what is read stays where it is.
  const attached = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (attached.current === element) return;
    attached.current = element;
    observer.current?.disconnect();
    hold.current?.end();
    observer.current = hold.current = null;
    if (!element) return;
    const near = new IntersectionObserver(
      (seen) => {
        for (const { target, isIntersecting } of seen) {
          setFar(target, !isIntersecting);
          if (!isIntersecting) target.setAttribute("data-still", ""); // it came long ago: it doesn't come in again
        }
      },
      { root: element, rootMargin: `${FAR * 100}% 0px` },
    );
    observer.current = near;
    for (const line of onPage.current) near.observe(line);
    hold.current = holdPlace(element, {
      atLatest: nowAtLatest,
      // Every line has another height at another width: those that aren't drawn are, once, to have theirs.
      rewrapped: () => {
        for (const line of onPage.current) {
          setFar(line, false);
          near.unobserve(line);
          near.observe(line);
        }
      },
    });
  });
  useEffect(
    () => () => {
      cancel.current?.();
      cancel.current = null;
      observer.current?.disconnect();
      hold.current?.end();
      attached.current = observer.current = hold.current = null;
    },
    [],
  );
  /** For the element of each line. */
  const line = useStableCallback((element: HTMLElement | null) => {
    if (!element) return;
    if (entersQuietly()) element.setAttribute("data-still", "");
    onPage.current.add(element);
    observer.current?.observe(element);
    return () => {
      onPage.current.delete(element);
      observer.current?.unobserve(element);
    };
  });

  const leaving = () => hold.current?.settle();
  const stays = () => hold.current?.stays() === true;

  return { start, shown, drawn, line, moved, reach, leaving, stays, loadEarlier };
}

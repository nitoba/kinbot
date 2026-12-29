// A room draws its latest rows and brings the ones before them as the person goes up, as a chat does (lib/chatScroll.ts). At the
// latest message the window moves on with the room; away from it, or once older rows were asked for, it only grows, so nothing the
// person is looking at goes away. The rows are all here already: older ones cost no request.
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { onFrame } from "../onFrame";
import { useStableCallback } from "../useStableCallback";

export const ROOM_BATCH = 20;
/** Closer to the end than this, the person is at the latest message and new ones keep it in view. */
const NEAR_END = 90;

type Row = { id: string; at: string };
const moment = (row: Row) => Date.parse(row.at) || 0;

/** The first row drawn: the one the window was opened at, or the one now in its place if that row is gone. */
export function windowStart(rows: readonly Row[], from: Row | null, batch = ROOM_BATCH): number {
  const latest = Math.max(0, rows.length - batch);
  if (!from) return latest;
  const at = rows.findIndex((row) => row.id === from.id);
  if (at >= 0) return Math.min(at, latest);
  const next = rows.findIndex((row) => moment(row) >= moment(from));
  return next < 0 ? latest : Math.min(next, latest);
}

export function useRoomWindow<R extends Row>({
  rows,
  follow,
}: {
  rows: readonly R[];
  /** Changes when something under the rows came or went: at the latest message, the end stays in view. */
  follow: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [from, setFrom] = useState<Row | null>(null);
  const stick = useRef(true);
  const start = windowStart(rows, from);
  const shown = useMemo(() => rows.slice(start), [rows, start]);

  /** How tall the room was as older rows were asked for: they go above what is being read. */
  const before = useRef<{ height: number; top: number } | null>(null);
  const openFrom = (index: number) => {
    const element = scroller.current;
    if (element) before.current = { height: element.scrollHeight, top: element.scrollTop };
    const row = rows[Math.max(0, index)];
    if (row) setFrom({ id: row.id, at: row.at });
  };
  const loadEarlier = () => openFrom(start - ROOM_BATCH);

  useLayoutEffect(() => {
    const element = scroller.current;
    const was = before.current;
    before.current = null;
    if (!element || !was || stick.current) return;
    // Browsers that also hold the position themselves would move twice.
    const anchoring = element.style.overflowAnchor;
    element.style.overflowAnchor = "none";
    element.scrollTop = was.top + element.scrollHeight - was.height;
    element.style.overflowAnchor = anchoring;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- once older rows are in
  }, [start]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && stick.current) element.scrollTop = element.scrollHeight;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- as rows come and go, not as they are drawn
  }, [rows.length, start, follow]);

  const read = useStableCallback(() => {
    const element = scroller.current;
    if (!element) return;
    stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_END;
    const first = rows[start];
    if (!stick.current && !from && first) setFrom({ id: first.id, at: first.at });
  });
  const onScroll = useMemo(() => onFrame(read), [read]);

  // Going up brings the rows before their button is reached.
  const button = useRef<HTMLButtonElement>(null);
  const ahead = useEffectEvent((seen: IntersectionObserverEntry[]) => {
    if (seen.at(-1)?.isIntersecting) loadEarlier();
  });
  useEffect(() => {
    if (!start || !button.current) return;
    const observer = new IntersectionObserver((seen) => ahead(seen), {
      root: scroller.current,
      rootMargin: "1200px 0px 0px",
    });
    observer.observe(button.current);
    return () => observer.disconnect();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the button is another place once older rows are in
  }, [start]);

  // A row to go to may be further up than what is drawn.
  const wanted = useRef<(() => void) | null>(null);
  const goTo = (go: () => void) => {
    stick.current = false;
    go();
    onScroll(); // it may be in sight already, with nothing to scroll
  };
  const reveal = (id: string, go: () => void) => {
    const index = rows.findIndex((row) => row.id === id);
    if (index < 0) return;
    if (index >= start) return goTo(go);
    wanted.current = go;
    openFrom(index);
  };
  useEffect(() => {
    const go = wanted.current;
    wanted.current = null;
    if (go) goTo(go);
  });

  return { scroller, shown, start, button, loadEarlier, onScroll, reveal };
}

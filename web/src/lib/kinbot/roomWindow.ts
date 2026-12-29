// Where a person is in a room or a topic: near the latest message new ones keep it in view, and away from it nothing moves what is
// being read. The lines on the page are lineWindow.ts's, as in a chat (lib/chatScroll.ts).
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef } from "react";
import { useStableCallback } from "../useStableCallback";
import { latestLines, useLineWindow } from "./lineWindow";

/** Closer to the end than this, the person is at the latest message and new ones keep it in view. */
const NEAR_END = 90;

type Row = { id: string; at: string };

export function useRoomWindow<R extends Row>({
  id,
  rows,
  ready,
  follow,
}: {
  id: string;
  rows: readonly R[];
  /** The conversations the rows come from were read. A room comes before them, and its answers fall in between its messages. */
  ready: boolean;
  /** Changes when something under the rows came or went: at the latest message, the end stays in view. */
  follow: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const view = useMemo(() => ({ ...latestLines(), id }), [id]); // another room opens at its own latest
  const atLatest = useRef(true);
  const { start, shown, drawn, line, moved, reach, leaving, stays, loadEarlier } = useLineWindow({
    view,
    lines: rows,
    ready,
    scroller,
    atLatest: () => atLatest.current,
  });

  // A row to go to may be further up than what is on the page.
  const wanted = useRef<{ row: string; go: () => void } | null>(null);
  useLayoutEffect(() => {
    atLatest.current = true;
    wanted.current = null;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- in each room
  }, [view]);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && atLatest.current) element.scrollTop = element.scrollHeight;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- as rows come and go, not as they are drawn
  }, [view, rows.length, follow]);

  // The browser says it once a frame, before anything is drawn: a new row can't put back someone who just left the end.
  const onScroll = useStableCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const near = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_END;
    // What came in may have moved the end away from them: holdPlace.ts goes after it.
    atLatest.current = near || (atLatest.current && stays());
    moved();
  });

  const reveal = (row: string, go: () => void) => {
    const index = rows.findIndex((one) => one.id === row);
    if (index < 0) return;
    if (index < start) {
      wanted.current = { row, go };
      return reach(row);
    }
    wanted.current = null;
    atLatest.current = false;
    leaving();
    go();
    onScroll(); // it may be in sight already, with nothing to scroll
  };
  const arrived = useEffectEvent(() => {
    if (wanted.current) reveal(wanted.current.row, wanted.current.go);
  });
  // oxlint-disable-next-line react/exhaustive-effect-dependencies -- once more rows are in
  useEffect(() => arrived(), [start]);

  return { scroller, shown, drawn, start, line, loadEarlier, onScroll, reveal };
}

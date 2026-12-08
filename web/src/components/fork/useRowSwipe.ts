// fork: a chat row's swipe on the phone sheet ("Swipe to archive", frame Icvcj). A touch that goes left drags the row
// over its three actions; it settles open, closed, or (dragged most of the way) archives. A scroll is left to the list.
// The rules are lib/fork/chatSwipe.ts; this is only the pointer wiring.
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ACTIONS_WIDTH, dragOffset, swipeAxis, swipeEnd, type SwipeAxis } from "../../lib/fork/chatSwipe";

type Touch = {
  id: number;
  x: number;
  y: number;
  from: number;
  axis: SwipeAxis;
  last: { x: number; t: number };
  v: number;
};

export function useRowSwipe({
  enabled,
  open,
  onOpen,
  onClose,
  onFull,
}: {
  enabled: boolean;
  /** The row is resting open, over its actions. */
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  /** A release past the "all the way" line: archive the chat. */
  onFull: () => void;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const touch = useRef<Touch | null>(null);
  const current = useRef(0);
  const swallow = useRef(false);

  const down = (event: ReactPointerEvent<HTMLElement>) => {
    if (!enabled || touch.current || event.pointerType === "mouse" || event.button !== 0) return;
    swallow.current = false;
    touch.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      from: open ? -ACTIONS_WIDTH : 0,
      axis: null,
      last: { x: event.clientX, t: event.timeStamp },
      v: 0,
    };
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const start = touch.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    start.axis ??= swipeAxis(dx, event.clientY - start.y, open);
    if (start.axis !== "x") return;
    if (!event.currentTarget.hasPointerCapture?.(event.pointerId))
      event.currentTarget.setPointerCapture?.(event.pointerId);
    const dt = event.timeStamp - start.last.t;
    if (dt > 0) start.v = (event.clientX - start.last.x) / dt;
    start.last = { x: event.clientX, t: event.timeStamp };
    const width = event.currentTarget.getBoundingClientRect().width || event.currentTarget.offsetWidth || 360;
    current.current = dragOffset(start.from, dx, width);
    setDrag(current.current);
  };
  const finish = (event: ReactPointerEvent<HTMLElement>, cancelled: boolean) => {
    const start = touch.current;
    if (!start || start.id !== event.pointerId) return;
    touch.current = null;
    if (start.axis !== "x") return;
    setDrag(null);
    swallow.current = true;
    if (cancelled) return;
    const width = event.currentTarget.getBoundingClientRect().width || event.currentTarget.offsetWidth || 360;
    const end = swipeEnd(current.current, start.v, width);
    if (end === "archive") onFull();
    else if (end === "open") onOpen();
    else onClose();
  };
  return {
    /** Where the row's face rests or is dragged to: zero, or negative over the actions. */
    offset: drag ?? (open ? -ACTIONS_WIDTH : 0),
    dragging: drag !== null,
    handlers: {
      onPointerDown: down,
      onPointerMove: move,
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => finish(event, false),
      onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => finish(event, true),
      // A drag that ends on the row is not a tap on it.
      onClickCapture: (event: { preventDefault: () => void; stopPropagation: () => void }) => {
        if (!swallow.current) return;
        swallow.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
    },
  };
}

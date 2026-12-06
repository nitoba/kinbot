// fork: the rail's scroll area (Guide · Sidebar). With many bots (15 in the activity fixture) the column is taller than
// the screen: it scrolls between the navigation's top and the account button, and a fade at each edge says there is more
// that way. A fade shows only on the side that has more, and eases in and out (opacity only).
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

type Edges = { top: boolean; bottom: boolean };

export function RailScroll({ children }: { children: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<Edges>({ top: false, bottom: false });
  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const top = el.scrollTop > 1;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    setEdges((current) => (current.top === top && current.bottom === bottom ? current : { top, bottom }));
  }, []);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    measure();
    // The column grows and shrinks with its content (a bot arrives, a section folds) and with the window.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    if (el.firstElementChild) observer?.observe(el.firstElementChild);
    return () => observer?.disconnect();
  }, [measure]);
  return (
    <div
      className="kin-rail-scroll relative min-h-0 flex-1 overflow-hidden"
      data-top={edges.top}
      data-bottom={edges.bottom}
    >
      <div
        ref={scroller}
        onScroll={measure}
        className="scroll-thin kin-rail-list h-full overflow-x-hidden overflow-y-auto px-[9px]"
      >
        <div>{children}</div>
      </div>
      <span className="kin-rail-fade kin-rail-fade-top" aria-hidden="true" />
      <span className="kin-rail-fade kin-rail-fade-bottom" aria-hidden="true" />
    </div>
  );
}

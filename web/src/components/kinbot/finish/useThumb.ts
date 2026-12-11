// The thumb of a segmented control, laid out from the chosen option's own box so it follows any label, count or width, and a
// control that wraps onto two lines. The first placement has no slide (there was nothing before it); after that CSS moves it.
import { useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";

type Box = { x: number; y: number; w: number; h: number };

/** The thumb's style, or null until it has a place. The options carry `data-id`. */
export function useThumb(row: RefObject<HTMLElement | null>, value: string, count: number): CSSProperties | null {
  const [box, setBox] = useState<Box | null>(null);
  useLayoutEffect(() => {
    const element = row.current;
    if (!element || !count) return;
    const options = [...element.querySelectorAll<HTMLElement>("[data-id]")];
    const measure = () => {
      const chosen = options.find((option) => option.dataset.id === value);
      if (!chosen) return;
      const next = { x: chosen.offsetLeft, y: chosen.offsetTop, w: chosen.offsetWidth, h: chosen.offsetHeight };
      setBox((now) =>
        now && now.x === next.x && now.y === next.y && now.w === next.w && now.h === next.h ? now : next,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const option of options) observer.observe(option);
    return () => observer.disconnect();
  }, [row, value, count]);
  return box && { width: box.w, height: box.h, transform: `translate(${box.x}px, ${box.y}px)` };
}

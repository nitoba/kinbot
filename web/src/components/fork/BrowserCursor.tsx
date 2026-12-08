// fork: the Bot's cursor over the picture (#119, "Motion 2"). T3 sends a `pointer` move, waits 160 ms and then a click (and 40 ms
// more); the cursor glides to the point in the same 160 ms, then a ring pulses where it clicked. The point is in the page's CSS
// pixels, so it is put on the picture the way the picture is on screen (letterboxed). Reduced motion makes it jump.
import { useEffect, useState, type RefObject } from "react";
import { fitBox, pagePoint } from "../../lib/fork/browserState";

type Box = { width: number; height: number; naturalWidth: number; naturalHeight: number };

export function BrowserCursor({
  img,
  pointer,
  viewport,
  label,
  color,
}: {
  img: RefObject<HTMLImageElement | null>;
  pointer: { x: number; y: number; sequence: number; click: number };
  viewport: { width: number; height: number };
  label: string;
  color?: string;
}) {
  const [box, setBox] = useState<Box | null>(null);
  useEffect(() => {
    const el = img.current;
    if (!el) return;
    const read = () =>
      setBox({
        width: el.clientWidth,
        height: el.clientHeight,
        naturalWidth: el.naturalWidth,
        naturalHeight: el.naturalHeight,
      });
    read();
    el.addEventListener("load", read);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    observer?.observe(el);
    return () => {
      el.removeEventListener("load", read);
      observer?.disconnect();
    };
  }, [img]);
  const fit =
    box && fitBox({ width: box.width, height: box.height }, { width: box.naturalWidth, height: box.naturalHeight });
  if (!fit) return null;
  const at = pagePoint(pointer, viewport, fit);
  return (
    <span
      className="kin-cursor"
      data-flip={at.x > fit.left + fit.width - 70 ? "" : undefined}
      aria-hidden="true"
      style={
        { transform: `translate(${at.x}px, ${at.y}px)`, ...(color ? { "--cursor": color } : {}) } as React.CSSProperties
      }
    >
      {pointer.click > 0 && <span key={pointer.click} className="kin-cursor-ring" />}
      <svg className="kin-cursor-arrow" width="18" height="18" viewBox="0 0 18 18">
        <path
          d="M2 1.5 15 8l-5.4 1.6L7.6 15z"
          fill="var(--cursor, #2fd6a2)"
          stroke="#fff"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      </svg>
      <span className="kin-cursor-tag">{label}</span>
    </span>
  );
}

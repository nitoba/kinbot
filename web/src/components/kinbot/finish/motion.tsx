// Movement that CSS alone can't do: a list whose items come, go and change place, and a number that runs to its value. Both do
// nothing under reduced motion. A page's entrance is a class, `kf-enter`, on the element whose children are the page's blocks.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { reducedMotion } from "../../../lib/kinbot/reducedMotion";

type Seen = { x: number; y: number; w: number; h: number; element: HTMLElement };
const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

/** The items of a list by their `data-key`, and where each one is. */
function places(box: HTMLElement) {
  const out = new Map<string, Seen>();
  for (const child of box.children) {
    if (!(child instanceof HTMLElement) || child.dataset.key === undefined || child.dataset.ghost !== undefined)
      continue;
    out.set(child.dataset.key, {
      x: child.offsetLeft,
      y: child.offsetTop,
      w: child.offsetWidth,
      h: child.offsetHeight,
      element: child,
    });
  }
  return out;
}

/** What is gone leaves where it stood. */
function leave(box: HTMLElement, seen: Seen) {
  const ghost = seen.element.cloneNode(true) as HTMLElement;
  ghost.dataset.ghost = "";
  ghost.removeAttribute("id");
  ghost.inert = true;
  ghost.setAttribute("aria-hidden", "true");
  Object.assign(ghost.style, {
    position: "absolute",
    left: `${seen.x}px`,
    top: `${seen.y}px`,
    width: `${seen.w}px`,
    height: `${seen.h}px`,
    margin: "0",
    pointerEvents: "none",
  });
  box.append(ghost);
  const run = ghost.animate([{ opacity: 1 }, { opacity: 0, transform: "scale(0.96)" }], {
    duration: 140,
    easing: "ease-in",
  });
  const gone = () => ghost.remove();
  run.addEventListener("finish", gone);
  run.addEventListener("cancel", gone);
}

/**
 * The ref of a list: an item (a direct child with `data-key`) fades in when it arrives, slides when its place changes, and
 * fades out when it goes. The list needs `position: relative`. What is there the first time doesn't move.
 */
export function useListMotion<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const before = useRef<Map<string, Seen> | null>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const was = before.current;
    const now = places(box);
    before.current = now;
    if (!was || reducedMotion() || typeof box.animate !== "function") return;
    for (const [key, { x, y, element }] of now) {
      const old = was.get(key);
      if (!old)
        element.animate(
          [
            { opacity: 0, transform: "scale(0.96)" },
            { opacity: 1, transform: "none" },
          ],
          {
            duration: 220,
            easing: EASE,
          },
        );
      else if (Math.abs(old.x - x) > 1 || Math.abs(old.y - y) > 1)
        element.animate([{ transform: `translate(${old.x - x}px, ${old.y - y}px)` }, { transform: "none" }], {
          duration: 260,
          easing: EASE,
        });
    }
    for (const [key, seen] of was) if (!now.has(key)) leave(box, seen);
  });
  return ref;
}

/** A number that runs to its value (420 ms). `format` writes it. */
export function Count({ value, format = String }: { value: number; format?: (value: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    if (start === value) return;
    const took = reducedMotion() ? 0 : 420;
    const began = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const at = took ? Math.min(1, (now - began) / took) : 1;
      const next = start + (value - start) * (1 - (1 - at) ** 3);
      from.current = at === 1 ? value : next;
      setShown(from.current);
      if (at < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <span className="tabular">{format(Number.isInteger(value) ? Math.round(shown) : shown)}</span>;
}

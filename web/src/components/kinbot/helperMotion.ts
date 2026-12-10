// The team card's bits of DOM motion: a returning helper's face flying to its slot in the footer, the card easing between
// its team and its receipt, and "is this card in view". All of it is skipped under reduced motion or in a hidden tab.
import { useEffect, useState, type RefObject } from "react";
import { reducedMotion } from "../../lib/kinbot/faceMotion";

const find = (root: ParentNode, attribute: string, value: string) =>
  [...root.querySelectorAll<HTMLElement>(`[${attribute}]`)].find(
    (element) => element.getAttribute(attribute) === value,
  ) ?? null;

/**
 * A copy of the helper's face leaves its card and lands on its slot in the footer (the slot's own face fades in as it arrives:
 * `.kin-ht-slot-face`). The copy is decoration: it is hidden from assistive tech and never takes a click.
 */
export function flyFace(root: HTMLElement, helperId: string, slot: number) {
  if (reducedMotion() || typeof document === "undefined" || document.visibilityState === "hidden") return;
  const face = find(root, "data-helper-face", helperId);
  const target = find(root, "data-helper-slot", String(slot));
  if (!face || !target || typeof face.animate !== "function") return;
  const from = face.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  if (!from.width || !to.width) return;
  const copy = face.cloneNode(true) as HTMLElement;
  copy.removeAttribute("data-helper-face");
  copy.setAttribute("aria-hidden", "true");
  Object.assign(copy.style, {
    position: "fixed",
    left: `${from.left}px`,
    top: `${from.top}px`,
    width: `${from.width}px`,
    height: `${from.height}px`,
    margin: "0",
    zIndex: "60",
    pointerEvents: "none",
  });
  document.body.append(copy);
  const scale = to.width / from.width;
  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = to.top + to.height / 2 - (from.top + from.height / 2);
  const animation = copy.animate(
    [
      { transform: "none", opacity: 1 },
      {
        transform: `translate(${dx * 0.5}px, ${dy * 0.5 - 44}px) scale(${(1 + scale) / 2 + 0.15})`,
        opacity: 1,
        offset: 0.5,
      },
      { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, opacity: 1 },
    ],
    { duration: 620, easing: "cubic-bezier(.4,0,.2,1)" },
  );
  const remove = () => copy.remove();
  animation.addEventListener?.("finish", remove);
  animation.addEventListener?.("cancel", remove);
}

/** The card's height eases from one view to the other (team ↔ receipt): `from` is the height before the change. */
export function easeHeight(element: HTMLElement, from: number, to: number) {
  if (reducedMotion() || typeof element.animate !== "function" || from === to || from <= 0) return;
  element.animate([{ height: `${from}px` }, { height: `${to}px` }], {
    duration: 300,
    easing: "cubic-bezier(.4,0,.2,1)",
  });
}

/** False while the card is off screen or the tab is hidden: its light and loops wait. */
export function useAwake(ref: RefObject<Element | null>): boolean {
  const [awake, setAwake] = useState(true);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let inView = true;
    let shown = typeof document === "undefined" || document.visibilityState !== "hidden";
    const sync = () => setAwake(inView && shown);
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver((entries) => {
            const last = entries.at(-1);
            if (last) {
              inView = last.isIntersecting;
              sync();
            }
          });
    observer?.observe(element);
    const onVisibility = () => {
      shown = document.visibilityState !== "hidden";
      sync();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [ref]);
  return awake;
}

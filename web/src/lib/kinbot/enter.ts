// a list row fades up once, when it first appears (motion.css "8. Lists and values"). A CSS animation would
// replay every time React moves the row, and All chats reorders on every message; a Web Animation started here keeps
// running through a move, and React calls a stable ref again only for a new element.
// The duration and easing are the stylesheet's tokens, so reduced motion (--motion-in: 0s) runs nothing.

const entered = new WeakSet<Element>();

/** The stylesheet's, read for the first row there is: asking for them as each one appears styles the whole page each time. */
let motion: { duration: number; easing: string } | undefined;
function motionIn() {
  if (motion) return motion;
  const style = getComputedStyle(document.documentElement);
  const token = style.getPropertyValue("--motion-in").trim();
  const read = {
    duration: token ? parseFloat(token) * (token.endsWith("ms") ? 1 : 1000) : 180,
    easing: style.getPropertyValue("--ease-kin").trim() || "cubic-bezier(0.2, 0.8, 0.2, 1)",
  };
  if (token) motion = read; // the stylesheet is in
  return read;
}

let quiet = false;
/** What `draw` puts on the page was said long ago: it is there, and doesn't come in. */
export function withoutEntrance(draw: () => void) {
  quiet = true;
  try {
    draw();
  } finally {
    quiet = false;
  }
}
export const entersQuietly = () => quiet;

/** The ref callback for a row: `ref={enterOnce}`. */
export function enterOnce(element: HTMLElement | null) {
  if (!element || entered.has(element)) return;
  entered.add(element);
  if (quiet || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const { duration, easing } = motionIn();
  if (!duration) return;
  element.animate?.([{ opacity: 0, translate: "0 4px" }, {}], { duration, easing });
}

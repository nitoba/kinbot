// fork: a list row fades up once, when it first appears (fork-motion.css "8. Lists and values"). A CSS animation would
// replay every time React moves the row, and All chats reorders on every message; a Web Animation started here keeps
// running through a move, and React calls a stable ref again only for a new element.
// The duration and easing are the stylesheet's tokens, so reduced motion (--motion-in: 0s) runs nothing.

const entered = new WeakSet<Element>();

/** The ref callback for a row: `ref={enterOnce}`. */
export function enterOnce(element: HTMLElement | null) {
  if (!element || entered.has(element)) return;
  entered.add(element);
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const style = getComputedStyle(element);
  const token = style.getPropertyValue("--motion-in").trim();
  const duration = token ? parseFloat(token) * (token.endsWith("ms") ? 1 : 1000) : 180;
  if (!duration) return;
  element.animate?.([{ opacity: 0, translate: "0 4px" }, {}], {
    duration,
    easing: style.getPropertyValue("--ease-kin").trim() || "cubic-bezier(0.2, 0.8, 0.2, 1)",
  });
}

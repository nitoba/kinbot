// The message being read stays where it is when the conversation changes width (focus, Settings › Chat width). The browser's own
// scroll anchoring gives up when the column's own size changes, and Safari has none.

type Place = { scroller: HTMLElement; anchor: Element | null; from: number; part: number };

/** The page's zoom (Text size): rects are what the eye sees, `scrollTop` isn't. */
export const zoomOf = (element: HTMLElement) => element.getBoundingClientRect().height / element.offsetHeight || 1;

/** The block in sight from `top` down, inside out: the first one whole, or (`cut`) the smallest one the top edge crosses. */
export function blockAt(parent: Element, top: number, cut: boolean): Element | null {
  for (const child of parent.children) {
    const { display } = getComputedStyle(child);
    const box = child.getBoundingClientRect();
    if (display !== "contents") {
      if (!box.height || box.bottom <= top + 1 || display.startsWith("inline")) continue;
      if (box.top >= top - 1) return cut ? null : child;
    }
    const inner = blockAt(child, top, cut);
    if (inner) return inner;
    if (cut && display !== "contents") return child;
  }
  return null;
}

/** What the person is reading: the first block whole in the upper half of the window; in a longer one, the part at its top. */
function placeOf(scroller: HTMLElement): Place[] {
  if (!scroller.offsetHeight) return []; // hidden
  if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 1)
    return [{ scroller, anchor: null, from: 0, part: 0 }]; // at the latest message, it stays at the latest
  const { top, height } = scroller.getBoundingClientRect();
  const whole = blockAt(scroller, top, false);
  const from = whole ? whole.getBoundingClientRect().top - top : Infinity;
  if (whole && from < height / 2) return [{ scroller, anchor: whole, from, part: 0 }];
  const anchor = blockAt(scroller, top, true);
  if (!anchor) return [];
  // It wraps again at another height: the same part of it goes back to the edge.
  const box = anchor.getBoundingClientRect();
  return [{ scroller, anchor, from: 0, part: (top - box.top) / box.height }];
}

/** Makes a change to the page's layout, done when `change` returns, and puts every conversation on screen back where it was read. */
export function keepPlace(change: () => void) {
  const places = [...document.querySelectorAll<HTMLElement>("[data-keep-place]")].flatMap(placeOf);
  change();
  for (const { scroller, anchor, from, part } of places) {
    if (!scroller.isConnected || !scroller.offsetHeight) continue;
    if (!anchor) scroller.scrollTop = scroller.scrollHeight;
    else if (anchor.isConnected) {
      const box = anchor.getBoundingClientRect();
      const now = box.top + box.height * part - scroller.getBoundingClientRect().top;
      scroller.scrollTop += (now - from) / zoomOf(scroller);
    }
    scroller.dispatchEvent(new Event("kin-place-kept"));
  }
}

// What is being read stays where it is while something over it comes, goes or changes height. Safari doesn't do it; the others do
// (scroll anchoring), but not at the very top, nor when the place read changes its own look in the same frame, as a message does
// under the pointer. So each time the conversation changes height, before the frame is drawn, it is looked at, and put back if nobody did.
import { blockAt, zoomOf } from "./keepPlace";

export type Hold = {
  /** The browser holds the place by itself, and a scroll that is going on isn't cut by it. */
  native: boolean;
  /** Said before something is put in over what is read. */
  before: () => void;
  /** Said before the page goes somewhere else in the conversation. */
  settle: () => void;
  /** Asked as the browser says it scrolled, before `settle`: they were at the end and it is the page that took it away. */
  stays: () => boolean;
  end: () => void;
};

const GESTURES = ["wheel", "touchmove", "pointerdown"] as const;
const SCROLLS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);
const anchors = () => typeof CSS !== "undefined" && !!CSS.supports?.("overflow-anchor", "auto");

/** The first line that isn't all above the window. */
function lineAt(lines: ArrayLike<Element>, top: number): Element | undefined {
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (lines[mid]!.getBoundingClientRect().bottom > top + 1) high = mid;
    else low = mid + 1;
  }
  return lines[low];
}

export function holdPlace(
  scroller: HTMLElement,
  { atLatest, rewrapped }: { atLatest: () => boolean; rewrapped: () => void },
): Hold {
  const native = anchors();
  const content = scroller.firstElementChild;
  const lines = scroller.getElementsByClassName("kin-line");
  /** The block at the top of the window and how far down the conversation it is, with where the person was. */
  let held: { block: Element; down: number } | null = null;
  let top = 0;
  let atEnd = true;
  let end = Infinity;
  /** They took hold of the scroll since they were last at the end. */
  let moving = false;
  const endNow = () => scroller.scrollHeight - scroller.clientHeight;
  /** They were at the end, and it is the conversation that changed height and took it away: nobody left it. */
  const stays = () => atEnd && !moving && endNow() !== end;
  const downOf = (block: Element) =>
    (block.getBoundingClientRect().top - scroller.getBoundingClientRect().top) / zoomOf(scroller) + scroller.scrollTop;
  const read = () => {
    top = scroller.scrollTop;
    const there = endNow() - top <= 1;
    atEnd = there || stays();
    end = endNow();
    if (there) moving = false;
    const edge = scroller.getBoundingClientRect().top;
    const line = atEnd ? undefined : lineAt(lines, edge);
    const inside = line && line.getBoundingClientRect().top < edge ? line : undefined;
    const block = (inside && (blockAt(inside, edge, false) ?? blockAt(inside, edge, true))) ?? line;
    held = block ? { block, down: downOf(block) } : null;
  };
  /** How far what is read was moved by what came over it. */
  const shift = () => (held?.block.isConnected ? downOf(held.block) - held.down : 0);
  const putBack = () => {
    // A person's scroll was read before this, in the same frame: any other is the browser's, holding a line over the end.
    if (atEnd && atLatest()) {
      scroller.scrollTop = scroller.scrollHeight;
      return;
    }
    // Moved since by the browser or by someone who went somewhere: it is where it should be.
    if (Math.abs(scroller.scrollTop - top) >= 1) return;
    if (Math.abs(shift()) >= 0.5) scroller.scrollTop += shift();
  };
  /** Lines that came since the last frame are over the person already as they go on scrolling, or somewhere else. */
  const settle = () => {
    if (!native && Math.abs(shift()) >= 0.5) scroller.scrollTop += shift();
    read();
  };
  let width = content?.clientWidth ?? 0;
  let settling: ReturnType<typeof setTimeout> | undefined;
  const resized = new ResizeObserver(() => {
    putBack();
    read();
    const now = content?.clientWidth ?? 0;
    if (now === width) return;
    width = now;
    clearTimeout(settling);
    settling = setTimeout(() => {
      read();
      rewrapped();
      putBack();
      read();
    }, 150);
  });
  if (content) resized.observe(content);
  resized.observe(scroller);
  const took = () => void (moving = true);
  const key = (event: KeyboardEvent) => {
    const typing = event.target instanceof Element && event.target.closest("textarea, input, [contenteditable]");
    if (SCROLLS.has(event.key) && !typing) took();
  };
  for (const gesture of GESTURES) scroller.addEventListener(gesture, took, { passive: true });
  document.addEventListener("keydown", key, true);
  scroller.addEventListener("scroll", settle, { passive: true });
  scroller.addEventListener("kin-place-kept", read);
  scroller.addEventListener("chat-search-reveal", settle); // said right before it goes there

  return {
    native,
    settle,
    stays,
    before() {
      // At the very top the browser holds nothing: a pixel down it does.
      if (native && top <= 0 && !atEnd) scroller.scrollTop = top = 1;
    },
    end() {
      clearTimeout(settling);
      resized.disconnect();
      for (const gesture of GESTURES) scroller.removeEventListener(gesture, took);
      document.removeEventListener("keydown", key, true);
      scroller.removeEventListener("scroll", settle);
      scroller.removeEventListener("kin-place-kept", read);
      scroller.removeEventListener("chat-search-reveal", settle);
    },
  };
}

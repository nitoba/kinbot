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
  end: () => void;
};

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
  const downOf = (block: Element) =>
    (block.getBoundingClientRect().top - scroller.getBoundingClientRect().top) / zoomOf(scroller) + scroller.scrollTop;
  const read = () => {
    top = scroller.scrollTop;
    atEnd = scroller.scrollHeight - top - scroller.clientHeight <= 1;
    const edge = scroller.getBoundingClientRect().top;
    const line = atEnd ? undefined : lineAt(lines, edge);
    const inside = line && line.getBoundingClientRect().top < edge ? line : undefined;
    const block = (inside && (blockAt(inside, edge, false) ?? blockAt(inside, edge, true))) ?? line;
    held = block ? { block, down: downOf(block) } : null;
  };
  /** How far what is read was moved by what came over it. */
  const shift = () => (held?.block.isConnected ? downOf(held.block) - held.down : 0);
  const putBack = () => {
    // Moved since by the browser or by someone who went somewhere: it is where it should be.
    if (Math.abs(scroller.scrollTop - top) >= 1) return;
    if (atEnd && atLatest()) scroller.scrollTop = scroller.scrollHeight;
    else if (Math.abs(shift()) >= 0.5) scroller.scrollTop += shift();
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
  scroller.addEventListener("scroll", settle, { passive: true });
  scroller.addEventListener("kin-place-kept", read);
  scroller.addEventListener("chat-search-reveal", settle); // said right before it goes there

  return {
    native,
    settle,
    before() {
      // At the very top the browser holds nothing: a pixel down it does.
      if (native && top <= 0 && !atEnd) scroller.scrollTop = top = 1;
    },
    end() {
      clearTimeout(settling);
      resized.disconnect();
      scroller.removeEventListener("scroll", settle);
      scroller.removeEventListener("kin-place-kept", read);
      scroller.removeEventListener("chat-search-reveal", settle);
    },
  };
}

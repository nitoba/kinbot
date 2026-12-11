// The sums behind ScrollStrip (components/kinbot/ScrollStrip.tsx): which side has more, and where to scroll.

/** A pixel of slack: a zoomed page gives fractions, and half a pixel of "more" is not more. */
const SLACK = 1;
/** Room kept beside a chip brought into view, so neither the fade nor the arrow covers it. */
export const REVEAL_ROOM = 48;

export type StripBox = { scrollLeft: number; clientWidth: number; scrollWidth: number };

/** The sides that hold something out of view. */
export const stripEdges = ({ scrollLeft, clientWidth, scrollWidth }: StripBox) => ({
  start: scrollLeft > SLACK,
  end: scrollLeft + clientWidth < scrollWidth - SLACK,
});

const clamp = (left: number, { clientWidth, scrollWidth }: StripBox) =>
  Math.max(0, Math.min(left, Math.max(0, scrollWidth - clientWidth)));

/** Where the strip scrolls for an item at `left` (from the content's start) to be in view; the same place when it is. */
export function revealLeft(box: StripBox, item: { left: number; width: number }, room = REVEAL_ROOM) {
  const keep = Math.max(0, Math.min(room, (box.clientWidth - item.width) / 2));
  if (item.left - keep < box.scrollLeft) return clamp(item.left - keep, box);
  if (item.left + item.width + keep > box.scrollLeft + box.clientWidth)
    return clamp(item.left + item.width + keep - box.clientWidth, box);
  return box.scrollLeft;
}

/** Where an arrow goes: most of a view further, so the last chip seen stays as a landmark. */
export const pageLeft = (box: StripBox, way: -1 | 1) =>
  clamp(box.scrollLeft + way * Math.max(80, box.clientWidth * 0.75), box);

/** Where the wheel goes; null when the strip can't go further that way, so the page scrolls instead. */
export function wheelLeft(box: StripBox, delta: number) {
  const next = clamp(box.scrollLeft + delta, box);
  return Math.abs(next - box.scrollLeft) < 0.5 ? null : next;
}

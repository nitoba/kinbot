// fork: the rules of the phone sheet's swipe on a chat row ("Swipe to archive", frame Icvcj): which way a touch is going,
// where the row rests and when a swipe goes all the way to archive. Pure, so a test states them without a pointer.

/** Three actions, 72 px each: Pin, Rename, Archive. */
export const ACTION_WIDTH = 72;
export const ACTIONS_WIDTH = ACTION_WIDTH * 3;
/** A touch has to move this far before it is a swipe or a scroll. */
export const LOCK_DISTANCE = 8;
/** Dragged past this share of the row, a release archives without asking for a second tap. */
export const FULL_SWIPE = 0.6;
/** A quick flick (px per ms) opens or closes the row from a short drag. */
export const FLICK_VELOCITY = 0.45;
const FLICK_MIN = 24;

export type SwipeAxis = "x" | "y" | null;
export type SwipeEnd = "open" | "close" | "archive";

/**
 * Which way a touch is going, once it has moved `LOCK_DISTANCE`: "x" when it goes sideways, "y" when it is a scroll
 * (the list keeps it), null while it is too small to tell. A closed row only starts on a leftward drag.
 */
export function swipeAxis(dx: number, dy: number, rowOpen: boolean): SwipeAxis {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < LOCK_DISTANCE) return null;
  if (Math.abs(dx) <= Math.abs(dy) * 1.2) return "y";
  return dx < 0 || rowOpen ? "x" : "y";
}

/** The row's offset (zero or negative) while a finger drags it from `from`: never right of rest, never past the row. */
export function dragOffset(from: number, dx: number, rowWidth: number) {
  return Math.min(0, Math.max(-rowWidth, from + dx));
}

/** Where a release leaves the row. `velocity` is px per ms, negative to the left. */
export function swipeEnd(offset: number, velocity: number, rowWidth: number): SwipeEnd {
  if (offset <= -rowWidth * FULL_SWIPE) return "archive";
  if (velocity <= -FLICK_VELOCITY && offset <= -FLICK_MIN) return "open";
  if (velocity >= FLICK_VELOCITY) return "close";
  return offset <= -ACTIONS_WIDTH / 2 ? "open" : "close";
}

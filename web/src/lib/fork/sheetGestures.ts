// fork: the two rules a bottom sheet needs beyond React: when a downward drag closes it, and where Tab goes while it is
// open. Pure on purpose, so a test states them without a pointer or a layout engine.

/** A drag this far down closes the sheet, however slowly. */
export const SWIPE_DISTANCE = 96;
/** A short, quick flick (px per ms) closes it too, once it has moved at least `SWIPE_FLICK_MIN`. */
export const SWIPE_VELOCITY = 0.6;
export const SWIPE_FLICK_MIN = 32;

/** Whether a drag of `dy` px (positive is down) that lasted `ms` should close the sheet. */
export function swipeDismisses(dy: number, ms: number) {
  if (dy >= SWIPE_DISTANCE) return true;
  return dy >= SWIPE_FLICK_MIN && dy / Math.max(ms, 1) >= SWIPE_VELOCITY;
}

/**
 * Where Tab should land inside a trapped container, or null to let the browser move on its own. Tab on the last
 * control wraps to the first, Shift+Tab on the first wraps to the last, and focus that has left the container
 * (or sits on the container itself) comes back in.
 */
export function trapTarget<T>(items: readonly T[], active: T | null, shift: boolean, container: T | null): T | null {
  const first = items[0];
  const last = items.at(-1);
  if (!first || !last) return container;
  const inside = active !== null && active !== container && items.includes(active);
  if (shift) return !inside || active === first ? last : null;
  return !inside || active === last ? first : null;
}

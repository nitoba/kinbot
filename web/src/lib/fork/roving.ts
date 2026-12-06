// fork: arrow keys within a radio group or a tab list, as WAI-ARIA has them: the arrows move to the next or the
// previous choice and wrap around, Home and End go to the ends. The caller selects and focuses the choice it returns.
import type { KeyboardEvent } from "react";

/** The choice a key moves to from `index` among `count`; null for a key that doesn't move. */
export function rovingStep(key: string, index: number, count: number): number | null {
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return (index + 1) % count;
    case "ArrowLeft":
    case "ArrowUp":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/** A keydown handler for one of a group's choices, which are its parent's children in order: select, then focus. */
export function rovingKeys(index: number, count: number, select: (index: number) => void) {
  return (event: KeyboardEvent<HTMLElement>) => {
    const next = rovingStep(event.key, index, count);
    if (next === null) return;
    event.preventDefault();
    select(next);
    (event.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
  };
}

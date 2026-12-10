// A step that just changed answers nobody yet. Double-clicking an answer (or holding Enter on it) would otherwise land the
// second click on whatever row of the next step came up in the same place. For a moment after the step changes, rows don't answer.
import { useLayoutEffect, useRef } from "react";

/** How long the rows of a new step stay deaf to clicks. Short enough that nobody who read the new step notices it. */
export const STEP_ARM_MS = 350;

/** Returns `isArmed()`: true while the rows of the step just shown should still ignore a click. The first step never waits. `ms`: for how long. */
export function useStepArming(step: number, ms = STEP_ARM_MS) {
  const seen = useRef(step);
  const until = useRef(0);
  useLayoutEffect(() => {
    if (seen.current === step) return;
    seen.current = step;
    until.current = performance.now() + ms;
  }, [step, ms]);
  return () => performance.now() < until.current;
}

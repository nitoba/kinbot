// fork: something that comes and goes (a chip, the composer's status line) enters and leaves instead of popping. React
// removes a node the moment its condition is false, so a piece that should fade out has to be kept for the length of
// its leave. `usePresence(on)` says whether to still render it (`mounted`) and whether it is on its way out (`leaving`,
// the CSS hook `data-leaving`). Under reduced motion it leaves at once. It derives from props while rendering, so the
// first paint of an arrival is already mounted; only the end of a leave is a timer.
import { useEffect, useState } from "react";
import { reducedMotion } from "./faceMotion";

/** The leave animation is --motion-out (120 ms); the node stays this long, then goes. */
export const LEAVE_MS = 130;
/** A panel's leave is --motion-panel-out (180 ms). */
export const PANEL_LEAVE_MS = 190;

export function usePresence(on: boolean, ms = LEAVE_MS) {
  const [state, setState] = useState({ mounted: on, leaving: false });
  if (on && (!state.mounted || state.leaving)) setState({ mounted: true, leaving: false });
  else if (!on && state.mounted && !state.leaving)
    setState(reducedMotion() ? { mounted: false, leaving: false } : { mounted: true, leaving: true });
  const leaving = state.leaving;
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setState({ mounted: false, leaving: false }), ms);
    return () => window.clearTimeout(timer);
  }, [leaving, ms]);
  return state;
}

// a field's save state as a hook. `run(write)` shows Saving…, then Saved or the error; `retry()` repeats the write.
import { useEffect, useMemo, useState } from "react";
import { fieldSaver, IDLE, type FieldState } from "../../lib/kinbot/fieldSave";
import { reducedMotion } from "../../lib/kinbot/reducedMotion";
import { LEAVE_MS } from "../../lib/kinbot/presence";

export function useFieldSave() {
  const [state, setState] = useState<FieldState>(IDLE);
  const saver = useMemo(() => fieldSaver(setState), []);
  useEffect(() => saver.dispose, [saver]);
  return { state, run: saver.run, retry: saver.retry };
}

export type FieldSave = ReturnType<typeof useFieldSave>;

/**
 * What a field's status shows: its state, and for a moment after it goes back to idle the last one it showed, `leaving`,
 * so "✓ Saved" fades out instead of vanishing. It follows `state` while rendering; only the end of the leave is a timer.
 * Under reduced motion it leaves at once.
 */
export function useFieldStatus(state: FieldState) {
  const [view, setView] = useState<{ state: FieldState; leaving: boolean }>({ state, leaving: false });
  if (state.kind !== "idle" && (view.state !== state || view.leaving)) setView({ state, leaving: false });
  else if (state.kind === "idle" && view.state.kind !== "idle" && !view.leaving)
    setView(reducedMotion() ? { state: IDLE, leaving: false } : { state: view.state, leaving: true });
  const leaving = view.leaving;
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setView({ state: IDLE, leaving: false }), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);
  return view;
}

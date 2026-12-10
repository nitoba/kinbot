// A thing that has just appeared answers nobody yet. When a request or a list of steps comes in above what the pointer is on, the
// control under the pointer is another one a moment later; a click that was meant for the old one must not land on the new one.
// `useArmed(key)` is true for `ms` after the page first draws and after every change of `key`; the caller makes the controls
// inert (no pointer, no focus) while it is.
import { useEffect, useState } from "react";

/** Short enough that nobody who read the new thing notices; long enough for a double click that was already on its way. */
export const ARM_MS = 350;

export function useArmed(key: unknown, ms = ARM_MS): boolean {
  const [seen, setSeen] = useState(key);
  const [armed, setArmed] = useState(true);
  if (!Object.is(seen, key)) {
    setSeen(key);
    setArmed(true);
  }
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), ms);
    return () => window.clearTimeout(timer);
  }, [armed, ms, seen]);
  return armed;
}

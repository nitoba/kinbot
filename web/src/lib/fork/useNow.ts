// fork: the clock a live counter reads: it ticks every second while `on`, and never otherwise. It lived in
// components/fork/WorkLog.tsx; the tool call rows read it too, and WorkLog imports them, so it sits here.
import { useEffect, useState } from "react";

export function useNow(on: boolean, every = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    // A first reading right away, so a counter that starts late does not show a stale second.
    const first = window.setTimeout(() => setNow(Date.now()), 0);
    const timer = window.setInterval(() => setNow(Date.now()), every);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [on, every]);
  return now;
}

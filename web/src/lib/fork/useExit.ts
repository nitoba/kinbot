// fork (#75): keeps a thing on screen for a moment after it goes away, so it can fade out (the storyboard's leaves are the
// arrival reversed). `shown` is the value now, or the last one while it leaves; `leaving` is true during that moment.
// Reduced motion keeps the moment and CSS makes it a fade.
import { useEffect, useState } from "react";

export const EXIT_MS = 140;

export function useExit<T>(value: T | null, ms = EXIT_MS): { shown: T | null; leaving: boolean } {
  const [kept, setKept] = useState<T | null>(value);
  // A new value is kept as it arrives (state adjusted while rendering, not in an effect); letting go waits `ms`.
  if (value !== null && value !== kept) setKept(value);
  useEffect(() => {
    if (value !== null) return;
    const timer = setTimeout(() => setKept(null), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return { shown: value ?? kept, leaving: value === null && kept !== null };
}

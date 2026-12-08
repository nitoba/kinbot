// fork: the motion of the theme engine that needs a little code (issue #118, board "Motion · a theme change is something you
// watch happen"). The rest is CSS (fork-themes.css). Every one of these lands at once under reduced motion.
import { useEffect, useRef, useState } from "react";
import { mix, parseColor, toHex } from "../../../../shared/fork-theme-color.mts";
import { reducedMotion } from "./faceMotion";

export const FIX_MS = 260;
export const COUNT_MS = 220;

const ease = (t: number) => 1 - (1 - t) ** 3;

/** "Fix": the colour slides to the nearest readable value (260 ms), each frame handed to `apply`. Returns a cancel. */
export function slideColour(from: string, to: string, apply: (colour: string) => void, ms = FIX_MS): () => void {
  const a = parseColor(from);
  const b = parseColor(to);
  if (!a || !b || reducedMotion()) {
    apply(to);
    return () => {};
  }
  const start = performance.now();
  let frame = 0;
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / ms);
    apply(t >= 1 ? to : toHex(mix(a, b, ease(t))));
    if (t < 1) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}

/** True for a moment after `level` turns to "block": the row shakes 2 px (200 ms). */
export function useShake(level: string, ms = 220): boolean {
  const before = useRef(level);
  const [shaking, setShaking] = useState(false);
  useEffect(() => {
    const was = before.current;
    before.current = level;
    if (level !== "block" || was === "block" || reducedMotion()) return;
    setShaking(true);
    const timer = window.setTimeout(() => setShaking(false), ms);
    return () => window.clearTimeout(timer);
  }, [level, ms]);
  return shaking;
}

/** True for a moment after a row's badge turns from not-ok to ok: the small burst of "Fix". */
export function useBurst(level: string, ms = 420): boolean {
  const before = useRef(level);
  const [burst, setBurst] = useState(false);
  useEffect(() => {
    const was = before.current;
    before.current = level;
    if (level !== "ok" || was === "ok" || reducedMotion()) return;
    setBurst(true);
    const timer = window.setTimeout(() => setBurst(false), ms);
    return () => window.clearTimeout(timer);
  }, [level, ms]);
  return burst;
}

/** A number that counts up (or down) to `value` over 220 ms, for the % chip of Interface size. */
export function useCountUp(value: number, ms = COUNT_MS): number {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    if (reducedMotion() || from.current === value) {
      from.current = value;
      setShown(value);
      return;
    }
    const start = performance.now();
    const origin = from.current;
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      setShown(Math.round(origin + (value - origin) * ease(t)));
      if (t < 1) frame = requestAnimationFrame(step);
      else from.current = value;
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
      from.current = value;
    };
  }, [value, ms]);
  return shown;
}

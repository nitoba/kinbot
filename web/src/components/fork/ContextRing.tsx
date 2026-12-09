// fork: the context meter's ring (#65, boards "19 · Context"). It is drawn from a reading and nothing else: an empty grey
// ring for "no usage yet" (so the header never jumps), a dashed one for "usage didn't arrive", an arc for a percentage.
// The arc grows over 400 ms and the number counts up with it; the colour changes only at a band edge (60 %, 80 %) and
// cross-fades there. Under reduced motion the arc doesn't grow: it fades in at its value.
import { useEffect, useRef, useState } from "react";
import { reducedMotion } from "../../lib/fork/faceMotion";
import { tokensLabel, type ContextReading } from "../../lib/fork/contextUsage";

export const ARC_MS = 400;
const R = 8;
const CIRCUMFERENCE = 2 * Math.PI * R;

/** The number shown on the way to `target`: it counts from where it was over ARC_MS (at once under reduced motion). */
export function useCountUp(target: number, from = 0): number {
  const [shown, setShown] = useState(from);
  const last = useRef(from);
  useEffect(() => {
    if (reducedMotion() || last.current === target) {
      last.current = target;
      setShown(target);
      return;
    }
    const start = performance.now();
    const origin = last.current;
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ARC_MS);
      const eased = 1 - (1 - t) * (1 - t) * (1 - t);
      const value = Math.round(origin + (target - origin) * eased);
      last.current = value;
      setShown(value);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return shown;
}

/** The percentage on the ring, or the tokens when the window is unknown, "–" when usage didn't arrive, 0 % when none. */
export function useRingLabel(reading: ContextReading): string {
  const pct = useCountUp(reading.kind === "ok" ? reading.pct : 0);
  if (reading.kind === "ok") return `${pct}%`;
  if (reading.kind === "tokens") return tokensLabel(reading.used);
  if (reading.kind === "unreadable") return "–";
  return "0%";
}

export function ContextRing({ reading, size = 16 }: { reading: ContextReading; size?: number }) {
  const target = reading.kind === "ok" ? reading.pct : 0;
  // The arc starts empty and is set a frame later, so the first paint of a value grows instead of jumping.
  const [arc, setArc] = useState(0);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setArc(target));
    return () => cancelAnimationFrame(frame);
  }, [target]);
  const band = reading.kind === "ok" ? reading.band : "calm";
  return (
    <svg
      className="kin-ctx-ring"
      data-band={band}
      data-kind={reading.kind}
      width={size}
      height={size}
      viewBox="0 0 20 20"
      aria-hidden="true"
    >
      <circle
        className="kin-ctx-track"
        cx="10"
        cy="10"
        r={R}
        fill="none"
        strokeWidth="2.4"
        strokeDasharray={reading.kind === "unreadable" ? "2.6 2.6" : undefined}
      />
      {reading.kind === "ok" && (
        <circle
          key={reducedMotion() ? target : "arc"}
          className="kin-ctx-arc"
          cx="10"
          cy="10"
          r={R}
          fill="none"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE * (1 - (reducedMotion() ? target : arc) / 100)}
          transform="rotate(-90 10 10)"
        />
      )}
    </svg>
  );
}

// Two pieces for anything that is measured and fetched (the speech models first, board "40 · Dictation"):
// - `GradeRing`: one ring, always the same size, that says the grade, then the download (%), the check of the file, the
//   end (a wave goes out of it) and a failure. Its arc never spins: it only grows.
// - `SpeedTape`: a strip of bars lit as far as the thing is fast. Over its card or row (`data-tape-play`), it fills in the
//   thing's own time.
import { clsx } from "clsx";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { CheckIcon, ShieldCheckIcon, TriangleAlertIcon } from "../../../icons";
import { gradeArc, gradeTone, tapeFill } from "../../../lib/kinbot/voiceModels";

export type RingState =
  | { kind: "grade"; grade: string | null }
  | { kind: "progress"; value: number; paused?: boolean }
  | { kind: "verifying" }
  | { kind: "ready" }
  | { kind: "error" };

/** "A-" as the board writes it: the letter, and its sign raised. */
export function GradeText({ grade }: { grade: string }) {
  const letter = grade.trim()[0] ?? "";
  const sign = grade.trim().slice(1).replace("-", "−");
  return (
    <>
      {letter}
      {sign && <sup>{sign}</sup>}
    </>
  );
}

export function GradeRing({
  state,
  size = 52,
  label,
  className,
}: {
  state: RingState;
  /** 52 in a card, 40 in a row, 64 at the head of Settings. */
  size?: number;
  /** What it says, for a screen reader (the grade and what it means, or how far it got). */
  label?: string;
  className?: string;
}) {
  const arc =
    state.kind === "grade"
      ? gradeArc(state.grade)
      : state.kind === "progress"
        ? Math.max(0.02, Math.min(1, state.value / 100))
        : state.kind === "verifying"
          ? 0.28
          : state.kind === "ready"
            ? 1
            : 0.3;
  const tone =
    state.kind === "grade"
      ? gradeTone(state.grade)
      : state.kind === "progress"
        ? state.paused
          ? "paused"
          : "progress"
        : state.kind;
  // The end: a wave goes out once when the ring turns to "ready".
  const [wave, setWave] = useState(0);
  const was = useRef(state.kind);
  useEffect(() => {
    if (state.kind === "ready" && was.current !== "ready") setWave((n) => n + 1);
    was.current = state.kind;
  }, [state.kind]);
  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-tone={tone}
      className={clsx("kf-ring", className)}
      style={{ "--size": `${size}px`, "--arc": arc } as CSSProperties}
    >
      <svg viewBox="0 0 40 40" aria-hidden="true">
        <circle cx="20" cy="20" r="17" pathLength={100} className="kf-ring-track" />
        <circle cx="20" cy="20" r="17" pathLength={100} className="kf-ring-arc" />
      </svg>
      <span className="kf-ring-face" aria-hidden="true">
        {state.kind === "grade" ? (
          state.grade ? (
            <GradeText grade={state.grade} />
          ) : (
            "–"
          )
        ) : state.kind === "progress" ? (
          <span className="kf-ring-pct">{Math.floor(state.value)}%</span>
        ) : state.kind === "verifying" ? (
          <ShieldCheckIcon size={Math.round(size * 0.34)} />
        ) : state.kind === "ready" ? (
          <CheckIcon size={Math.round(size * 0.36)} />
        ) : (
          <TriangleAlertIcon size={Math.round(size * 0.32)} />
        )}
      </span>
      {wave > 0 && <span key={wave} className="kf-ring-wave" aria-hidden="true" />}
    </span>
  );
}

/** Heights of the bars, the same every time: a voice drawn once. */
const HEIGHTS = Array.from({ length: 48 }, (_, i) => {
  const value = Math.abs(Math.sin(i * 1.71) * Math.cos(i * 0.63)) * 0.75 + Math.abs(Math.sin(i * 0.37)) * 0.25;
  return Math.round((0.28 + 0.72 * value) * 100) / 100;
});
/** A model slower than this for 30 s of speech lights its tape in the warning colour. */
const SLOW_SECONDS = 10;

export function SpeedTape({
  seconds,
  bars = 32,
  className,
}: {
  /** The time it takes for 30 s of speech here; null when nobody measured it. */
  seconds: number | null;
  bars?: number;
  className?: string;
}) {
  const lit = Math.round(tapeFill(seconds) * bars);
  return (
    <span
      aria-hidden="true"
      data-slow={seconds !== null && seconds > SLOW_SECONDS ? "" : undefined}
      className={clsx("kf-tape", className)}
      style={{ "--n": bars, "--secs": `${Math.min(30, Math.max(0.3, seconds ?? 30))}s` } as CSSProperties}
    >
      {Array.from({ length: bars }, (_, i) => (
        <i
          key={i}
          data-lit={i < lit ? "" : undefined}
          style={{ "--i": i, "--h": HEIGHTS[(i * 3) % HEIGHTS.length] } as CSSProperties}
        />
      ))}
    </span>
  );
}

// fork: the moods Kinbot's face can wear while it hosts the onboarding (docs/design/DESIGN.md, 2026-12-07), and the eyes that
// follow the pointer. The mood is only the face; the bulb stays the gateway's state, except for the three moods that ask the
// onboarding to light it (`lampFor`). KinbotMark.tsx draws them, fork-logo.css shows them.
import type { MarkState } from "./markState";

export const KINBOT_MOODS = [
  "idle",
  "curious",
  "happy",
  "celebrate",
  "sad",
  "surprised",
  "oops",
  "thinking",
  "wink",
  "sleeping",
] as const;
export type KinbotMood = (typeof KINBOT_MOODS)[number];

/**
 * The bulb for a mood on top of the connection's state: thinking and celebrating breathe the working halo, "oops" goes
 * amber. A link that is already reconnecting or down keeps its own bulb, because that is the truth the person needs.
 */
export function lampFor(mood: KinbotMood, base: MarkState = "ok"): MarkState {
  if (base === "reconnecting" || base === "down") return base;
  if (mood === "thinking" || mood === "celebrate") return "working";
  if (mood === "oops") return "reconnecting";
  return base;
}

/** How far the eyes travel toward the pointer, in the mark's own 128-unit space. */
export const GAZE_MAX = 4;

/** The eyes' offset for a pointer at (dx, dy) from the face's centre: toward it, never more than `GAZE_MAX`. */
export function gazeOffset(dx: number, dy: number, max = GAZE_MAX): { x: number; y: number } {
  const distance = Math.hypot(dx, dy);
  if (distance < 1) return { x: 0, y: 0 };
  // Close to the face the eyes move less than the full reach; beyond 240 px they are at it.
  const reach = max * Math.min(1, distance / 240);
  return { x: (dx / distance) * reach, y: (dy / distance) * reach };
}

/**
 * Points an SVG's eyes (`--gaze-x`, `--gaze-y`, read by fork-logo.css) at the pointer, at most once a frame. Does nothing
 * under reduced motion. Returns the way back, which also puts the eyes at rest.
 */
export function followPointer(face: SVGSVGElement): () => void {
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  if (reduced) return () => {};
  let frame = 0;
  let at: { x: number; y: number } | null = null;
  const paint = () => {
    frame = 0;
    if (!at) return;
    const box = face.getBoundingClientRect();
    const { x, y } = gazeOffset(at.x - (box.left + box.width / 2), at.y - (box.top + box.height / 2));
    face.style.setProperty("--gaze-x", `${x.toFixed(2)}px`);
    face.style.setProperty("--gaze-y", `${y.toFixed(2)}px`);
  };
  const move = (event: PointerEvent) => {
    at = { x: event.clientX, y: event.clientY };
    if (!frame) frame = requestAnimationFrame(paint);
  };
  window.addEventListener("pointermove", move, { passive: true });
  return () => {
    window.removeEventListener("pointermove", move);
    if (frame) cancelAnimationFrame(frame);
    face.style.removeProperty("--gaze-x");
    face.style.removeProperty("--gaze-y");
  };
}

// fork: a face's motion by status transition, on the character engine's own states (Guide · Characters; DESIGN.md
// "Interface viva"). Loops (working, thinking, writing…) are the engine's. What the engine lacks is the one-shot: the
// engine's states never end by themselves. These hooks start one on a change of status, never on a render:
//  - waiting: a gentle glance (`curious`: the eyes look at you, a slow sway), not the bouncing `notifying`;
//  - failed: one short shake (CSS, `[data-face-shake]`), then the still, sad `sad` face;
//  - a run that finishes: `happy`, or `celebrate` after a long one, for CHEER_MS, then back to idle.
// Reduced motion: no shake and no cheer; the badge and the face's still pose stay.
import { useEffect, useRef, useState } from "react";
import { CELEBRATE_AFTER_MS, CHEER_MS } from "../avatarActivity";
import type { AvatarState } from "../character";
import type { FaceStatus } from "./faceBadge";

export const SHAKE_MS = 480;

export const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

const FAILED = new Set<AvatarState>(["failed", "alerting"]);
const WAITING = new Set<AvatarState>(["waiting", "notifying"]);

/** The engine state a state is drawn with. Only the two the guide asks to change are mapped. */
export function engineState(state: AvatarState): AvatarState {
  return FAILED.has(state) ? "sad" : WAITING.has(state) ? "curious" : state;
}

/** A shake plays when a face moves into failure, never when it is already there. */
export const shakesOnChange = (previous: AvatarState | undefined, next: AvatarState) =>
  previous !== undefined && FAILED.has(next) && !FAILED.has(previous);

/** The finish cheer for a status change, or null: only working → idle is a run that finished well. */
export function cheerOnChange(
  previous: FaceStatus | undefined,
  next: FaceStatus,
  workedMs: number | null,
): "happy" | "celebrate" | null {
  if (previous !== "working" || next !== "idle") return null;
  return workedMs !== null && workedMs >= CELEBRATE_AFTER_MS ? "celebrate" : "happy";
}

/** True for SHAKE_MS after `state` changes into failure. */
export function useShake(state: AvatarState) {
  // Derived from `state` during render (React's way to follow a prop); only the end of the shake is a timer.
  const [handled, setHandled] = useState(state);
  const [shaking, setShaking] = useState(false);
  if (handled !== state) {
    setHandled(state);
    setShaking(shakesOnChange(handled, state) && !reducedMotion());
  }
  useEffect(() => {
    if (!shaking) return;
    const timer = window.setTimeout(() => setShaking(false), SHAKE_MS);
    return () => window.clearTimeout(timer);
  }, [shaking]);
  return shaking;
}

/** The cheer a status that is hand-fed (Home, Work, Needs you…) earns when its run finishes; null otherwise. */
export function useFinishCheer(status: FaceStatus, cheerMs = CHEER_MS): "happy" | "celebrate" | null {
  const previous = useRef(status);
  const startedAt = useRef<number | null>(null);
  const [cheer, setCheer] = useState<"happy" | "celebrate" | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = status;
    // A run's clock starts when the face first says "working", and stops with it.
    if (status === "working") startedAt.current ??= Date.now();
    const next = reducedMotion()
      ? null
      : cheerOnChange(before, status, startedAt.current === null ? null : Date.now() - startedAt.current);
    if (status !== "working") startedAt.current = null;
    // A timer, even for "now": the cheer is a one-shot that starts on this change and ends by itself.
    const timers = [window.setTimeout(() => setCheer(next), 0)];
    if (next) timers.push(window.setTimeout(() => setCheer(null), cheerMs));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [status, cheerMs]);
  return cheer;
}

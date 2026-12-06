// fork: a face's motion by status transition, on the character engine's own states (Guide · Characters; DESIGN.md
// "Interface viva"). Loops (working, thinking, writing…) are the engine's. What the engine lacks is the one-shot: the
// engine's states never end by themselves. These hooks start one on a change of status, never on a render:
//  - waiting: a gentle glance (`curious`: the eyes look at you, a slow sway), not the bouncing `notifying`;
//  - failed: one short shake (CSS, `[data-face-shake]`), then the still, sad `sad` face;
//  - a run that completes: `happy`, or `celebrate` after a long one, for CHEER_MS, then back to idle.
// Until T3's first shell snapshot lands (`shellPending`) a face has nothing true to say, so the first real reading is
// its first render: no shake and no cheer for what was already so when the page opened.
// Reduced motion: no shake and no cheer; the badge and the face's still pose stay.
import { useEffect, useState } from "react";
import { CELEBRATE_AFTER_MS, CHEER_MS } from "../avatarActivity";
import type { AvatarState } from "../character";
import type { ThreadShell } from "../types";
import { useApp } from "../../store";
import type { FaceStatus } from "./faceBadge";

export const SHAKE_MS = 480;

export const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/** False until T3's first shell snapshot lands; a change read before then is not a change. */
export const useFaceReady = () => useApp((s) => !s.shellPending);

const FAILED = new Set<AvatarState>(["failed", "alerting"]);
const WAITING = new Set<AvatarState>(["waiting", "notifying"]);

/** The engine state a state is drawn with. Only the two the guide asks to change are mapped. */
export function engineState(state: AvatarState): AvatarState {
  return FAILED.has(state) ? "sad" : WAITING.has(state) ? "curious" : state;
}

/** A shake plays when a face moves into failure, never when it is already there. */
export const shakesOnChange = (previous: AvatarState | undefined, next: AvatarState) =>
  previous !== undefined && FAILED.has(next) && !FAILED.has(previous);

/** What a thread's shell says about its latest run: how it ended, and when it started and stopped. */
export type RunEnd = Pick<ThreadShell, "latestRunStartedAt" | "latestRunCompletedAt"> & { status: string | null };

const time = (value: string | null | undefined) => {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/**
 * The finish cheer for a status change, or null. Only working → idle on a run the shell says completed just now
 * cheers (a stopped or failed run does not), and the run's own start and end say whether it was a long one.
 */
export function cheerOnChange(
  previous: FaceStatus | undefined,
  next: FaceStatus,
  run: RunEnd | null,
  now: number,
): "happy" | "celebrate" | null {
  if (previous !== "working" || next !== "idle" || run?.status !== "completed") return null;
  const finished = time(run.latestRunCompletedAt);
  if (finished === null || now - finished >= CHEER_MS) return null;
  const started = time(run.latestRunStartedAt);
  return started !== null && finished - started >= CELEBRATE_AFTER_MS ? "celebrate" : "happy";
}

/** True for SHAKE_MS after `state` changes into failure. */
export function useShake(state: AvatarState, ready: boolean) {
  // Derived from `state` during render (React's way to follow a prop); only the end of the shake is a timer.
  const [handled, setHandled] = useState({ state, ready });
  const [shaking, setShaking] = useState(false);
  if (handled.state !== state || handled.ready !== ready) {
    setHandled({ state, ready });
    if (handled.state !== state) setShaking(handled.ready && shakesOnChange(handled.state, state) && !reducedMotion());
  }
  useEffect(() => {
    if (!shaking) return;
    const timer = window.setTimeout(() => setShaking(false), SHAKE_MS);
    return () => window.clearTimeout(timer);
  }, [shaking]);
  return shaking;
}

/** What the thread's shell says about its latest run now, or null without a thread. */
function runEnd(threadId: string | null | undefined): RunEnd | null {
  const shell = threadId ? useApp.getState().threads[threadId] : undefined;
  return shell ? { ...shell, status: shell.activityRunStatus ?? shell.status } : null;
}

/** The cheer a status that is hand-fed (Home, Work, the map…) earns when its thread's run completes; null otherwise. */
export function useFinishCheer(
  status: FaceStatus,
  threadId: string | null | undefined,
  cheerMs = CHEER_MS,
): "happy" | "celebrate" | null {
  const ready = useFaceReady();
  // The change is followed during render; what it earns is worked out after it, when the time can be read.
  const [handled, setHandled] = useState({ status, ready });
  const [change, setChange] = useState<{ from: FaceStatus; to: FaceStatus } | null>(null);
  const [cheer, setCheer] = useState<"happy" | "celebrate" | null>(null);
  if (handled.status !== status || handled.ready !== ready) {
    setHandled({ status, ready });
    if (handled.status !== status) setChange(handled.ready ? { from: handled.status, to: status } : null);
  }
  useEffect(() => {
    if (!change) return;
    // The status comes from the same store, so the shell read now is the one that moved it.
    const next = reducedMotion() ? null : cheerOnChange(change.from, change.to, runEnd(threadId), Date.now());
    // A timer, even for "now": the cheer is a one-shot that starts on this change and ends by itself.
    const timers = [window.setTimeout(() => setCheer(next), 0)];
    if (next) timers.push(window.setTimeout(() => setCheer(null), cheerMs));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [change, threadId, cheerMs]);
  return cheer;
}

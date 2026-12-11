import { useEffect, useLayoutEffect, useReducer, useRef, useSyncExternalStore, type ComponentProps } from "react";
import { Avatar, useObjectDefinition } from "./Avatar";
import { useApp, type ThreadData } from "../store";
import { deriveActivity, holdStep, holdWake, type Hold, type LocalActivity } from "../lib/avatarActivity";
import type { AvatarState } from "../lib/character";
import { isLegacyDefinition } from "../lib/objectAvatars";
import { badgeForState, PAUSED_STATE, STUCK_STATE, type FaceBadgeKind } from "../lib/kinbot/faceBadge"; // Status badge
import { usePausedFace } from "../lib/kinbot/spendHooks"; // a bot its cap has stopped
import { useStuckFace } from "../lib/kinbot/useStuck"; // a run the watchdog says may be stuck (#57)

// ---------- this browser's own activity per thread (composer, uploads, voice) ----------
const local = new Map<string, LocalActivity>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

/** Shows a thread's composer or voice activity on every avatar of that thread while it lasts. */
export function useReportLocalActivity(threadId: string | null | undefined, activity: LocalActivity | null) {
  useEffect(() => {
    if (!threadId || !activity) return;
    local.set(threadId, activity);
    for (const listener of listeners) listener();
    return () => {
      if (local.get(threadId) !== activity) return;
      local.delete(threadId);
      for (const listener of listeners) listener();
    };
  }, [threadId, activity]);
}

const loadedData = (data: ThreadData | undefined) => (data?.loaded ? data : null);

/** The state a thread's avatar shows now, held so it never flickers. */
export function useAvatarActivity(
  threadId: string | null | undefined,
  status: string | null | undefined,
  { quietWaiting = false } = {},
): AvatarState {
  return useThreadFace(threadId, status, { quietWaiting }).state; // The badge rides on the same derivation
}

/** The held state, and the status badge read from the same activity as if nothing kept it calm (`badge`). */
function useThreadFace(
  threadId: string | null | undefined,
  status: string | null | undefined,
  { quietWaiting = false, badge = false }: { quietWaiting?: boolean; badge?: boolean },
): { state: AvatarState; badge: FaceBadgeKind | null } {
  const [, rerun] = useReducer((n: number) => n + 1, 0);
  const localActivity = useSyncExternalStore(subscribe, () => (threadId ? (local.get(threadId) ?? null) : null));
  // The selector returns a string, so a token streaming into an open thread re-renders
  // this avatar only when the state or its next deadline actually changes.
  const derived = useApp((s) => {
    const input = {
      shell: threadId ? s.threads[threadId] : null,
      data: threadId ? loadedData(s.threadData[threadId]) : null,
      status,
    };
    const activity = deriveActivity({ ...input, local: localActivity, quietWaiting }, Date.now());
    // The badge says the bot's status, not this browser's typing nor a surface's calm. Those two only cut the
    // derivation short (local) or turn waiting to idle, so a second, cheap read is needed only then.
    const bare =
      badge && (localActivity || (quietWaiting && activity.state === "idle"))
        ? deriveActivity({ ...input, local: null, quietWaiting: false }, Date.now())
        : activity;
    return `${activity.state}|${activity.until ?? ""}|${badge ? (badgeForState(bare.state) ?? "") : ""}`;
  });
  const [wanted, untilText, badgeText] = derived.split("|") as [AvatarState, string, FaceBadgeKind | ""];
  const hold = useRef<{ quietWaiting: boolean; value: Hold } | null>(null);
  const now = Date.now();
  // A renderer change can change which waiting pose is allowed on this surface.
  const previous = hold.current?.quietWaiting === quietWaiting ? hold.current.value : null;
  const next = holdStep(previous, wanted, now);
  useLayoutEffect(() => {
    hold.current = { quietWaiting, value: next };
  });
  const wake = Math.min(untilText ? Number(untilText) : Infinity, holdWake(next, wanted) ?? Infinity);
  useEffect(() => {
    if (!Number.isFinite(wake)) return;
    const timer = window.setTimeout(rerun, Math.max(0, wake - Date.now()) + 20);
    return () => window.clearTimeout(timer);
  }, [wake]);
  return { state: next.shown, badge: badgeText || null };
}

/** An Avatar that acts out what its thread is doing. Replaces passing a state by hand. */
export function ActivityAvatar({
  threadId,
  status,
  quietWaiting,
  badge,
  workPose,
  stuck: stuckHere,
  ...props
}: Omit<ComponentProps<typeof Avatar>, "state" | "badge"> & {
  threadId: string | null | undefined;
  status: string | null | undefined;
  quietWaiting?: boolean;
  /** The watchdog flagged a chat this face stands for (a bot's row), whatever thread it is drawn with. */ stuck?: boolean;
  /** Wear the status badge. */ badge?: boolean;
  /** Act out every kind of work as the one full-size working pose, not the engine's folded effects (a speck, at a list's size). A face with a badge does. */ workPose?: boolean;
}) {
  const object = useObjectDefinition(props, quietWaiting === true);
  const showsWaiting = object && !isLegacyDefinition(object);
  const face = useThreadFace(threadId, status, { quietWaiting: quietWaiting && !showsWaiting, badge: badge === true }); // One derivation for the pose and the badge
  const paused = usePausedFace(threadId); // It rests, with a badge that says why
  // The watchdog says the run this face is working on may be stuck: it wears the stuck mood and its chip
  const working = status === "working" || face.badge === "working" || badgeForState(face.state) === "working";
  const flagged = useStuckFace(working ? threadId : null) !== null; // a hook runs on every render, so it is not behind the `||`
  const stuck = stuckHere === true || flagged; // `stuckHere`: the roster already said this bot is working and flagged
  const state = paused
    ? PAUSED_STATE
    : stuck
      ? STUCK_STATE
      : (workPose ?? badge) && badgeForState(face.state) === "working"
        ? "working"
        : face.state;
  return (
    <Avatar
      {...props}
      state={state}
      badge={badge ? (paused ? "paused" : stuck ? "stuck" : face.badge) : undefined}
      badgeLabel={paused?.label}
    />
  );
}

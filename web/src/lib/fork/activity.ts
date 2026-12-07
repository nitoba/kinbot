// fork: is the person here right now? A page tells the gateway every few seconds whether it is "active", and the gateway
// keeps pushes off the phone while a desktop is. Active is deliberately narrow: the tab is visible, has focus, and the
// person touched it recently. A tab left open behind another window, or on a locked screen, is not active, so the phone
// still hears from the bots while the person is away from their desk. (`server/fork-push-quiet.mts` is the other half.)
export type DeviceKind = "phone" | "desktop";

/** No key, click or scroll for this long and the person is away, even with the tab in front. */
export const IDLE_MS = 120_000;

/** A phone is what a touch screen is the main way in to; a laptop with a touch screen still has a mouse, so it is a desktop. */
export function deviceKindOf(env: { coarsePointer: boolean; mobileAgent: boolean }): DeviceKind {
  return env.coarsePointer || env.mobileAgent ? "phone" : "desktop";
}

export function deviceKind(): DeviceKind {
  const coarsePointer = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const mobileAgent =
    typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod|Mobile/iu.test(navigator.userAgent ?? "");
  return deviceKindOf({ coarsePointer, mobileAgent });
}

export function isActive(state: { visible: boolean; focused: boolean; lastInputAt: number; now: number }): boolean {
  return state.visible && state.focused && state.now - state.lastInputAt < IDLE_MS;
}

type Listening = { addEventListener(type: string, listener: () => void, options?: { passive: boolean }): void };

const INPUTS = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;
/** Moving the mouse counts as being here, but only checked this often: a mouse moves hundreds of times a second. */
const MOVE_EVERY_MS = 2_000;

/**
 * Remembers when the person last touched the page. `onWake` fires when an input arrives after the person had been idle,
 * so the gateway hears "active" within a moment of someone sitting down, not at the next heartbeat.
 */
export function watchInput(
  win: Listening,
  now: () => number = Date.now,
  onWake: () => void = () => {},
): { lastInputAt: () => number } {
  let last = now();
  const touched = () => {
    const was = now() - last >= IDLE_MS;
    last = now();
    if (was) onWake();
  };
  for (const type of INPUTS) win.addEventListener(type, touched, { passive: true });
  let moved = 0;
  win.addEventListener(
    "pointermove",
    () => {
      if (now() - moved < MOVE_EVERY_MS) return;
      moved = now();
      touched();
    },
    { passive: true },
  );
  return { lastInputAt: () => last };
}

/** One id per tab, kept for the life of the tab, so the gateway can tell a heartbeat from a new tab. */
export function clientId(): string {
  const KEY = "kinbot.client";
  try {
    const kept = sessionStorage.getItem(KEY);
    if (kept && /^[A-Za-z0-9_-]{8,64}$/u.test(kept)) return kept;
    const made = `${deviceKind()}-${crypto.randomUUID()}`;
    sessionStorage.setItem(KEY, made);
    return made;
  } catch {
    return `tab-${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
  }
}

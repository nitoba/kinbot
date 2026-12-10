// One clock for every helper card on the page. It ticks once a second while a card that needs it is mounted and the tab is
// in view; a hidden tab stops it, and coming back reads the time again. Cards that are finished subscribe to nothing.
import { useSyncExternalStore } from "react";

let now = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

const tick = () => {
  now = Date.now();
  for (const listener of listeners) listener();
};
const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";

function sync() {
  const wanted = listeners.size > 0 && visible();
  if (wanted && !timer) {
    now = Date.now();
    timer = setInterval(tick, 1000);
  } else if (!wanted && timer) {
    clearInterval(timer);
    timer = null;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1 && typeof document !== "undefined")
    document.addEventListener("visibilitychange", onVisibility);
  sync();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof document !== "undefined")
      document.removeEventListener("visibilitychange", onVisibility);
    sync();
  };
}

function onVisibility() {
  if (visible()) tick();
  sync();
}

/**
 * The time now in steps of `stepMs`, while `live`. A reader re-renders only when its step changes, so the team card asks for
 * 15 s and each running clock for 1 s. A card that is not live reads the time once and never re-renders for it.
 */
export function useClock(live: boolean, stepMs = 1000): number {
  const read = () => Math.floor(now / stepMs) * stepMs;
  return useSyncExternalStore(live ? subscribe : subscribeNothing, live ? read : () => frozen, () => frozen);
}

const frozen = Date.now();
const subscribeNothing = () => () => {};

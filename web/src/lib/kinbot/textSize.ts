// Text size (issue #305, Settings › Appearance): four steps, P / M / G / GG (en S / M / L / XL), for the whole app and for
// THIS device: a phone wants it bigger than a desktop, so the choice is kept in this browser, not on the gateway.
// It is the page's zoom (`--kin-zoom`, themes.css), the same switch "Interface size" used to be. A device that has not chosen
// yet keeps what the gateway's old shared "Interface size" said, so nobody's page changes size under them.
import { useSyncExternalStore } from "react";
import type { Settings } from "../types";

export const TEXT_SIZES = ["s", "m", "l", "xl"] as const;
export type TextSize = (typeof TEXT_SIZES)[number];
type Scale = NonNullable<Settings["uiScale"]>;

/** The zoom each step stands for, in percent. */
export const TEXT_SCALE: Record<TextSize, Scale> = { s: 90, m: 100, l: 110, xl: 125 };

const KEY = "kinbot.textSize";
const isSize = (value: unknown): value is TextSize => (TEXT_SIZES as readonly unknown[]).includes(value);

/** The step a zoom (the gateway's old shared setting) is closest to. */
export const sizeOfScale = (scale: number | undefined): TextSize =>
  TEXT_SIZES.reduce((best, size) =>
    Math.abs(TEXT_SCALE[size] - (scale ?? 100)) < Math.abs(TEXT_SCALE[best] - (scale ?? 100)) ? size : best,
  );

/** What this device chose, or null when it has not. Storage that cannot be read is "not chosen". */
export function deviceTextSize(): TextSize | null {
  try {
    const value = localStorage.getItem(KEY);
    return isSize(value) ? value : null;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener("storage", listener); // another tab of this browser changed it
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
};
let memory: TextSize | null = null; // when storage can't be written, the choice still holds until the page closes

/** Keeps the choice on this device and tells the page at once. */
export function setDeviceTextSize(size: TextSize) {
  memory = size;
  try {
    localStorage.setItem(KEY, size);
  } catch {
    /* A browser that won't store it still shows the choice until the page closes. */
  }
  for (const listener of listeners) listener();
}

/** This device's choice, live; null until it has chosen. */
export function useDeviceTextSize(): TextSize | null {
  return useSyncExternalStore(
    subscribe,
    () => deviceTextSize() ?? memory,
    () => null,
  );
}

/** The zoom to wear: this device's choice, else the gateway's old shared one, else 100. */
export const textScale = (device: TextSize | null, shared: Settings["uiScale"]): Scale =>
  device ? TEXT_SCALE[device] : (shared ?? 100);

/** Before the settings are known: a device that chose a size wears it at once, so the page does not jump when they arrive. */
export function applyTextSize(root: HTMLElement = document.documentElement) {
  const size = deviceTextSize();
  if (!size || size === "m") return;
  root.style.setProperty("--kin-zoom", String(TEXT_SCALE[size] / 100));
  root.dataset.zoom = String(TEXT_SCALE[size]);
}

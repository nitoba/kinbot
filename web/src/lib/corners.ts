// Corners are a look every device shares (Settings › Appearance › Shape and type; `settings.corners`, applied by
// lib/kinbot/themeLook.ts). This file only carries what the per-device "Square corners" switch left behind: until the
// settings arrive the old choice still shows, and once they do it moves to the shared setting, once.
import { saveSettings, useApp } from "../store";

const KEY = "bot.corners";
const legacySquare = (): boolean => {
  try {
    return localStorage.getItem(KEY) === "square";
  } catch {
    return false;
  }
};

/** Before the settings are known: show a square-cornered device square at once, so it does not flash round. */
export function applyCorners() {
  if (legacySquare()) document.documentElement.dataset.corners = "sharp";
}

const forget = () => {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* Storage may be unavailable. */
  }
};

/**
 * The device's old choice becomes the shared one, unless the shared one was already changed. The old choice is forgotten only
 * once the gateway has the new one: a save that fails leaves it, and the next load tries again.
 */
export function migrateDeviceCorners(corners: "sharp" | "soft" | "round" | undefined) {
  if (!legacySquare()) return;
  if (corners && corners !== "soft") return forget();
  void saveSettings({ corners: "sharp" }).then(forget, () => {});
}

export const squareCorners = (): boolean => useApp.getState().settings?.corners === "sharp";
export function setSquareCorners(square: boolean) {
  void saveSettings({ corners: square ? "sharp" : "soft" }).catch(() => {});
}

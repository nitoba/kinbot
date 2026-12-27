// Puts the chosen look on the page (issue #118). A preset is a `data-palette`; one of your own themes adds the colours it
// changed as inline custom properties, one `setProperty` each (never text in a <style>), and its CSS through the sanitizer,
// written out again from checked parts into one scoped <style>. Corners, font and Interface size are the same kind of switch:
// an attribute or a variable on <html>, so every device that reads the settings shows the same look.
import { cssToText, sanitizeCss } from "../../../../shared/theme-css.mts";
import {
  DEFAULT_PRESET,
  hasLightFace,
  isPresetId,
  presetFace,
  type FaceMode,
  type PresetId,
} from "../../../../shared/theme-presets.mts";
import { themeVars, type KinbotTheme } from "../../../../shared/theme.mts";
import type { Settings } from "../types";
import { reducedMotion } from "./reducedMotion";

export type Look = {
  dark: boolean;
  palette: PresetId;
  theme: KinbotTheme | null;
  corners: NonNullable<Settings["corners"]>;
  sides: NonNullable<Settings["messageSides"]>;
  font: NonNullable<Settings["font"]>;
  scale: NonNullable<Settings["uiScale"]>;
};

/**
 * The way back from a broken theme: `?safe` (or `?nocss`) on the address turns a theme and its CSS off for this load, whatever
 * the settings say, and the app says so with "Use default". It is read once, when the page loads.
 */
let safeMode = typeof location !== "undefined" && /[?&](?:safe|nocss)(?:[=&]|$)/.test(location.search);
export const themeSafeMode = () => safeMode;
export const setThemeSafeMode = (on: boolean) => void (safeMode = on);
/** Leaves safe mode: the address loses the parameter and the next look is whatever the settings say. */
export function leaveSafeMode() {
  safeMode = false;
  try {
    const url = new URL(location.href);
    url.searchParams.delete("safe");
    url.searchParams.delete("nocss");
    history.replaceState(history.state, "", url);
  } catch {
    /* A page with no history still works. */
  }
}

/** What the settings say to show, with your themes at hand. A theme that is not there (yet) is its settings' palette. */
export function lookOf(
  settings: Partial<Settings> | null | undefined,
  themes: readonly KinbotTheme[],
  systemDark: boolean,
): Look {
  const mode = settings?.theme ?? "dark";
  const dark = mode === "dark" || (mode === "system" && systemDark);
  const palette = isPresetId(settings?.palette) ? settings.palette : DEFAULT_PRESET;
  const theme = (!safeMode && settings?.themeId && themes.find((t) => t.id === settings.themeId)) || null;
  return {
    dark,
    palette,
    theme,
    corners: settings?.corners ?? "soft",
    sides: settings?.messageSides ?? "split",
    font: settings?.font ?? "geist",
    scale: settings?.uiScale ?? 100,
  };
}

/** The preset a page shows: AMOLED and Graphite have no light face, so light mode wears Midnight's, as it always has. */
export const paletteFor = (base: PresetId, dark: boolean): PresetId => presetFace(base, dark ? "dark" : "light").from;

export const CSS_ELEMENT_ID = "kin-theme-css";
const FADE_MS = 360;
let applied: string[] = [];
let lastKey = "";
let fadeTimer = 0;

/** Whether the colours on the page change with this look; the first one never fades, there was nothing before it. */
function colourKey(look: Look, vars: Record<string, string>) {
  return `${look.dark}|${paletteFor(look.theme?.base ?? look.palette, look.dark)}|${look.theme?.id ?? ""}|${JSON.stringify(vars)}`;
}

/** The whole app cross-fades to the new colours (320 ms): a class that gives colour properties a transition for a moment. */
function fade(root: HTMLElement) {
  if (reducedMotion()) return;
  root.classList.add("kin-theme-fade");
  window.clearTimeout(fadeTimer);
  fadeTimer = window.setTimeout(() => root.classList.remove("kin-theme-fade"), FADE_MS + 60);
}

function applyCss(root: HTMLElement, theme: KinbotTheme | null) {
  const existing = document.getElementById(CSS_ELEMENT_ID);
  // Read through the sanitizer again: what is on the page never depends on what was stored being clean.
  const text = theme?.css ? cssToText(sanitizeCss(theme.css).rules, true) : "";
  if (!text) {
    existing?.remove();
    delete root.dataset.kinCss;
    return;
  }
  const style = existing ?? Object.assign(document.createElement("style"), { id: CSS_ELEMENT_ID });
  if (style.textContent !== text) style.textContent = text;
  if (!existing) document.head.appendChild(style);
  root.dataset.kinCss = "";
}

export function applyLook(look: Look, root: HTMLElement = document.documentElement) {
  const mode: FaceMode = look.dark ? "dark" : "light";
  const base = look.theme?.base ?? look.palette;
  const vars = look.theme ? themeVars(look.theme, mode) : {};
  const key = colourKey(look, vars);
  if (lastKey && key !== lastKey) fade(root);
  lastKey = key;

  root.classList.toggle("dark", look.dark);
  root.dataset.palette = paletteFor(base, look.dark);
  for (const name of applied) if (!(name in vars)) root.style.removeProperty(name);
  for (const [name, value] of Object.entries(vars))
    if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value);
  applied = Object.keys(vars);
  applyCss(root, look.theme);

  if (look.corners === "soft") delete root.dataset.corners;
  else root.dataset.corners = look.corners;
  if (look.sides === "split") delete root.dataset.sides;
  else root.dataset.sides = look.sides;
  if (look.font === "geist") delete root.dataset.font;
  else root.dataset.font = look.font;
  root.style.setProperty("--kin-zoom", String(look.scale / 100));
  if (look.scale === 100) delete root.dataset.zoom;
  else root.dataset.zoom = String(look.scale);
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", getComputedStyle(root).getPropertyValue("--bg-app").trim() || "#000000");
}

export { hasLightFace };

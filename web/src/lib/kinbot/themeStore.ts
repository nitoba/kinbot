// Your own themes on this device's side of the gateway (issue #118). The gateway keeps them as files; this holds the
// list as the app reads it, through the same validator the gateway uses, and keeps it fresh when the window is used again.
import { create } from "zustand";
import { exportTheme, parseTheme, type KinbotTheme } from "../../../../shared/theme.mts";
import { api } from "../api";
import { t as tr } from "../i18n.ts";

export type StoredTheme = { theme: KinbotTheme; updatedAt: number };

type State = { items: StoredTheme[]; loaded: boolean; failed: boolean };
export const useThemes = create<State>(() => ({ items: [], loaded: false, failed: false }));

const supports = (value: string) => typeof CSS === "undefined" || !CSS.supports || CSS.supports("color", value);

/** A theme as the gateway sent it, or null when it does not read (it is then simply not shown). */
export function fromWire(entry: { id: string; updatedAt: number; file: Record<string, unknown> }): StoredTheme | null {
  const result = parseTheme(entry.file, { supports });
  return result.ok ? { theme: { ...result.theme, id: entry.id }, updatedAt: entry.updatedAt } : null;
}

export async function loadThemes(): Promise<void> {
  try {
    const { themes } = await api.themes();
    useThemes.setState({
      items: themes.map(fromWire).filter((t): t is StoredTheme => !!t),
      loaded: true,
      failed: false,
    });
  } catch {
    useThemes.setState((state) => ({ ...state, loaded: true, failed: !state.items.length }));
  }
}

/** Saves a theme (adds or replaces) and returns it as the gateway stored it. */
export async function saveTheme(theme: KinbotTheme): Promise<StoredTheme> {
  const stored = await api.putTheme(theme.id, exportTheme(theme));
  const entry = fromWire(stored);
  if (!entry) throw new Error(tr("themeLib.unreadable"));
  useThemes.setState((state) => ({ ...state, items: [entry, ...state.items.filter((t) => t.theme.id !== theme.id)] }));
  return entry;
}

export async function removeTheme(id: string): Promise<void> {
  await api.deleteTheme(id);
  useThemes.setState((state) => ({ ...state, items: state.items.filter((t) => t.theme.id !== id) }));
}

/** Puts a removed theme back (Undo), as it was. */
export const restoreTheme = (entry: StoredTheme) => saveTheme(entry.theme);

export const themeById = (id: string | undefined) => useThemes.getState().items.find((t) => t.theme.id === id)?.theme;

let watching = false;
/** Loads the list now and again whenever the window comes back, so a theme saved on another device shows up. */
export function watchThemes() {
  if (watching) return;
  watching = true;
  void loadThemes();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void loadThemes();
  });
}

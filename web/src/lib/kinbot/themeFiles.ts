// Theme files in and out of the browser (issue #118): reading a dropped, chosen or pasted file into a theme, a preset as a
// theme (to copy it or to export it), and the three ways out: download, copy as text, and the phone's share sheet.
import {
  PRESET_IDS,
  PRESET_LABELS,
  hasLightFace,
  presetFace,
  type FaceMode,
  type PresetId,
} from "../../../../shared/theme-presets.mts";
import { ROLES } from "../../../../shared/theme-roles.mts";
import {
  exportText,
  makeReadable,
  MAX_FILE_BYTES,
  newTheme,
  parseTheme,
  themeFileName,
  tooBigError,
  type ImportReport,
  type KinbotTheme,
  type ParseResult,
} from "../../../../shared/theme.mts";
import { t } from "../i18n.ts";

const supports = (value: string) => typeof CSS === "undefined" || !CSS.supports || CSS.supports("color", value);

/** A preset as a theme that changes nothing: what "Duplicate" and "Edit a copy" start from. Both faces when it has both. */
export function presetCopy(
  id: PresetId,
  name = t("words.copyOf", { name: PRESET_LABELS[id] }),
  themeId?: string,
): KinbotTheme {
  const theme = newTheme(name, id, "dark", themeId);
  return hasLightFace(id) ? { ...theme, faces: { ...theme.faces, light: { roles: {}, extra: {} } } } : theme;
}

/** A preset as a theme file's worth of colours: every role written out, so another app gets the same look. */
export function presetAsTheme(id: PresetId): KinbotTheme {
  const faces: KinbotTheme["faces"] = {};
  for (const mode of ["dark", "light"] as const) {
    const own =
      id === "amoled" || id === "graphite" ? (mode === "dark" ? presetFace(id, mode) : null) : presetFace(id, mode);
    if (own) faces[mode] = { roles: Object.fromEntries(ROLES.map((r) => [r.id, own.roles[r.id]])), extra: {} };
  }
  return { ...newTheme(PRESET_LABELS[id], id, "dark", id), faces };
}

export const presetIds = PRESET_IDS;

export type ReadOutcome =
  { ok: true; theme: KinbotTheme; report: ImportReport; source: "t3" | "kinbot" } | Extract<ParseResult, { ok: false }>;

/** Reads a file's text: what was found is repaired for reading, and the report says what was moved and what was left out. */
export function readThemeText(text: string, fallbackName?: string): ReadOutcome {
  const result = parseTheme(text, { fallbackName, supports });
  if (!result.ok) return result;
  const { theme, fixed } = makeReadable(result.theme);
  return { ...result, theme, report: { ...result.report, fixed } };
}

/** `Catppuccin-Mocha.json` is "Catppuccin Mocha". */
export const nameFromFile = (file: string) =>
  file
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[-_]+/g, " ")
    .trim()
    .slice(0, 48) || t("themeLib.imported");

/** Reads a file. A file over the limit is refused before it is read at all. */
export async function readThemeFile(file: File): Promise<ReadOutcome> {
  if (file.size > MAX_FILE_BYTES) return { ok: false, error: tooBigError(file.size) };
  return readThemeText(await file.text(), nameFromFile(file.name));
}

export function downloadTheme(theme: KinbotTheme) {
  const url = URL.createObjectURL(new Blob([exportText(theme)], { type: "application/json" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: themeFileName(theme) });
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function copyTheme(theme: KinbotTheme): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(exportText(theme));
    return true;
  } catch {
    return false;
  }
}

/** The system share sheet with the file in it, where the browser can share a file (a phone). */
export function canShareTheme(theme: KinbotTheme): boolean {
  try {
    const file = new File([exportText(theme)], themeFileName(theme), { type: "application/json" });
    return typeof navigator.share === "function" && !!navigator.canShare?.({ files: [file] });
  } catch {
    return false;
  }
}

export async function shareTheme(theme: KinbotTheme): Promise<boolean> {
  try {
    const file = new File([exportText(theme)], themeFileName(theme), { type: "application/json" });
    await navigator.share({ files: [file], title: theme.name });
    return true;
  } catch {
    return false;
  }
}

export type { FaceMode };

// The theme editor's logic (issue #118), apart from the screen: how a draft changes when a colour is picked, what a
// row's contrast badge says, and what "Make it readable" and "Fix" do. Pure functions over `KinbotTheme`, so they are tested
// without a DOM. The shared model (shared/theme*.mts) decides what a face's colours are and which pairs must read.
import {
  checkRoles,
  CONTRAST_RULES,
  fixRole,
  type ContrastResult,
  type Level,
} from "../../../../shared/theme-derive.mts";
import { newTheme, resolveFace, themeIdFromName, type KinbotTheme, type ThemeFace } from "../../../../shared/theme.mts";
import { presetFace, type FaceMode, type PresetId } from "../../../../shared/theme-presets.mts";
import { type RoleId, type RoleValues } from "../../../../shared/theme-roles.mts";
import { roleLabel } from "./themeWords.ts";
import { t } from "../i18n.ts";

export type EditorTab = "simple" | "advanced" | "shape";

const labelOf = (id: RoleId) => roleLabel(id);

/** A face of the theme to edit: its own, or (for a face the theme lacks) one that starts as the base preset's. */
export function faceOf(theme: KinbotTheme, mode: FaceMode): ThemeFace {
  return theme.faces[mode] ?? { roles: {}, extra: {} };
}

/** "Add light face": the other face starts out as the base preset's own, with nothing changed yet. */
export function addFace(theme: KinbotTheme, mode: FaceMode): KinbotTheme {
  return theme.faces[mode] ? theme : { ...theme, faces: { ...theme.faces, [mode]: { roles: {}, extra: {} } } };
}

function withFace(theme: KinbotTheme, mode: FaceMode, face: ThemeFace): KinbotTheme {
  return { ...theme, faces: { ...theme.faces, [mode]: face } };
}

/**
 * Simple: a background or an accent. Everything else is worked out from the two, so the colours that were set by hand
 * (Advanced) are let go; the one not touched keeps the value it has now. Returns what was let go, for the note.
 */
export function setSeed(
  theme: KinbotTheme,
  mode: FaceMode,
  key: "canvas" | "accent",
  value: string,
): { theme: KinbotTheme; letGo: number } {
  const face = faceOf(theme, mode);
  const resolved = resolveFace(theme, mode);
  const kept = {
    canvas: face.roles.canvas ?? resolved.canvas,
    accent: face.roles.accent ?? resolved.accent,
    [key]: value,
  };
  const letGo = Object.keys(face.roles).filter((r) => r !== "canvas" && r !== "accent").length;
  return { theme: withFace(theme, mode, { ...face, roles: { canvas: kept.canvas, accent: kept.accent } }), letGo };
}

/** Advanced: one role set by hand. */
export function setRole(theme: KinbotTheme, mode: FaceMode, role: RoleId, value: string): KinbotTheme {
  const face = faceOf(theme, mode);
  return withFace(theme, mode, { ...face, roles: { ...face.roles, [role]: value } });
}

export function resetRole(theme: KinbotTheme, mode: FaceMode, role: RoleId): KinbotTheme {
  const face = faceOf(theme, mode);
  const { [role]: _gone, ...roles } = face.roles;
  return withFace(theme, mode, { ...face, roles });
}

/** "Reset all": the face goes back to the base preset's, the T3-only colours it carries stay. */
export function resetFace(theme: KinbotTheme, mode: FaceMode): KinbotTheme {
  return theme.faces[mode] ? withFace(theme, mode, { roles: {}, extra: faceOf(theme, mode).extra }) : theme;
}

export const isChanged = (theme: KinbotTheme, mode: FaceMode, role: RoleId) => !!faceOf(theme, mode).roles[role];

/** The colour a role is, for the row's swatch and value. */
export const valueOf = (theme: KinbotTheme, mode: FaceMode, role: RoleId) => resolveFace(theme, mode)[role];

// ---- Contrast, as a row shows it ----

const SEVERITY: Record<Level, number> = { ok: 0, warn: 1, block: 2 };

export type RowBadge = {
  level: Level;
  ratio: number;
  /** "AA 12.4", "3.9 · hard to read", "2.1 · can't save". */
  text: string;
  /** The roles "Make it readable" / "Fix" would change. Empty when nothing needs it. */
  fixes: RoleId[];
  /** The sentence under an open row that reads badly: "On Cards this reads at 3.9:1. 4.5:1 is easy to read." */
  reason: string;
};

const ratio1 = (n: number) => (Math.floor(n * 10) / 10).toFixed(1);

/** What a row says about reading: the worst of the rules it takes part in, as the subject or as the background. */
export function badgeFor(results: readonly ContrastResult[], role: RoleId): RowBadge | null {
  const related = CONTRAST_RULES.filter((r) => r.subject === role || (r.against.includes(role) && r.subject !== role));
  const mine = results.filter((r) => related.some((rule) => rule.subject === r.subject));
  if (!mine.length) return null;
  const failing = mine
    .filter((r) => r.level !== "ok")
    .toSorted((a, b) => SEVERITY[b.level] - SEVERITY[a.level] || a.ratio - b.ratio);
  const shown =
    failing[0] ??
    mine.find((r) => r.subject === role) ??
    mine.find((r) => r.subject === "text") ??
    mine.toSorted((a, b) => a.ratio - b.ratio)[0];
  const level = failing[0]?.level ?? "ok";
  const ratio = shown.ratio;
  // "AA" means 4.5:1 or more (WCAG for body text); a hint or an edge that clears its lower bar of 3:1 is just fine.
  const text =
    level === "ok"
      ? ratio >= 4.5
        ? `${ratio >= 7 ? "AAA" : "AA"} ${ratio1(ratio)}`
        : t("themeEditor.fine", { ratio: ratio1(ratio) })
      : t("themeEditor.level", { ratio: ratio1(ratio), level });
  const fixes = [...new Set(failing.map((r) => r.subject))];
  const against = labelOf(shown.worst);
  const reason =
    level === "ok"
      ? ""
      : shown.subject === role
        ? t("themeLib.onThis", { against, ratio: ratio1(ratio), min: shown.min })
        : t("themeLib.thisOn", { subject: labelOf(shown.subject), ratio: ratio1(ratio), min: shown.min });
  return { level, ratio, text, fixes, reason };
}

export function contrastOfDraft(theme: KinbotTheme, mode: FaceMode) {
  return checkRoles(resolveFace(theme, mode));
}

/** How many roles of the face do not read, and whether any of them stops Save. */
export function problems(results: readonly ContrastResult[]) {
  const failing = results.filter((r) => r.level !== "ok");
  return {
    count: failing.length,
    blocked: failing.filter((r) => r.level === "block").length,
    roles: failing.map((r) => r.subject),
  };
}

/** The draft with these roles made readable: each moved the least it takes. Roles that already read are left alone. */
export function makeRolesReadable(theme: KinbotTheme, mode: FaceMode, roles: readonly RoleId[]): KinbotTheme {
  let next = theme;
  for (const role of roles) {
    const fix = fixRole(resolveFace(next, mode), role);
    if (fix) next = setRole(next, mode, role, fix);
  }
  return next;
}

/** Every role of the face that does not read, made readable. */
export function makeAllReadable(theme: KinbotTheme, mode: FaceMode): KinbotTheme {
  let next = theme;
  for (let pass = 0; pass < 2; pass += 1)
    next = makeRolesReadable(next, mode, problems(contrastOfDraft(next, mode)).roles);
  return next;
}

/** Whether a draft differs from what was saved (or from nothing, for a new one). */
export function isDirty(draft: KinbotTheme, saved: KinbotTheme | null): boolean {
  return (
    !saved ||
    JSON.stringify([draft.name, draft.base, draft.appearance, draft.faces, draft.css]) !==
      JSON.stringify([saved.name, saved.base, saved.appearance, saved.faces, saved.css])
  );
}

/** A new theme from a base: it starts as the base preset in the mode shown, nothing changed. */
export function startTheme(
  base: PresetId,
  mode: FaceMode,
  taken: (id: string) => boolean,
  name = t("themeLib.myTheme"),
): KinbotTheme {
  let id = themeIdFromName(name);
  for (let n = 2; taken(id); n += 1) id = themeIdFromName(`${name} ${n}`);
  const label = id === themeIdFromName(name) ? name : `${name} ${id.split("-").at(-1)}`;
  return newTheme(label, base, mode, id);
}

/** "<name> copy" of a theme, or of a preset (its base and the face it has). */
export function duplicate(source: KinbotTheme, taken: (id: string) => boolean): KinbotTheme {
  const base = t("words.copyOf", { name: source.name }).slice(0, 48);
  let id = themeIdFromName(base);
  let name = base;
  for (let n = 2; taken(id); n += 1) {
    name = `${base.slice(0, 44)} ${n}`;
    id = themeIdFromName(name);
  }
  return { ...source, id, name };
}

/** What a preset face looks like, as the editor's starting colours. */
export const presetRoles = (base: PresetId, mode: FaceMode): RoleValues => presetFace(base, mode).roles;

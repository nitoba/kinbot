// Kinbot's theme model (issue #118): a base preset plus the colours that were changed, for dark and light, in T3 Code's
// theme file format. `parseTheme` reads a file nobody vouched for (strict: a closed list of keys, safe colours only, a size
// cap); `exportTheme` writes one T3 Code reads too. Shared by the web app and the gateway so both judge a file the same way.
import { isSafeColor, mix, parseColor, toHex } from "./theme-color.mts";
import { sanitizeCss, cssToText, describeRemoved, MAX_CSS_INPUT, type CssRemoved } from "./theme-css.mts";
import { checkRoles, CONTRAST_RULES, resolveRoles, fixRole, blockers, warnings } from "./theme-derive.mts";
import { DEFAULT_PRESET, PRESET_IDS, isPresetId, presetFace, type FaceMode, type PresetId } from "./theme-presets.mts";
import {
  KNOWN_KEYS,
  ROLES,
  roleForKey,
  roleOf,
  type RoleId,
  type RoleOverrides,
  type RoleValues,
} from "./theme-roles.mts";

/** The newest `kinbot.format` this build reads. A file with a higher one is refused, not guessed at. */
export const THEME_FORMAT = 1;
/** What a file may weigh when it is read (T3 Code's own limit). */
export const MAX_FILE_BYTES = 256 * 1024;
/** What a stored theme may weigh, after the CSS was sanitized. */
export const MAX_THEME_BYTES = 64 * 1024;
export const MAX_NAME = 48;
export const MAX_THEMES = 200;

/** T3 Code's rule for a theme id, and the names that stay out of it: the three modes, and Kinbot's own presets. */
export const THEME_ID = /^(?!(?:system|light|dark)$)[a-z0-9][a-z0-9-]{0,47}$/;
const usableId = (value: string) => THEME_ID.test(value) && !isPresetId(value);
export const isThemeId = (value: unknown): value is string => typeof value === "string" && usableId(value);

export type ThemeFace = { roles: RoleOverrides; extra: Record<string, string> };
export type KinbotTheme = {
  id: string;
  name: string;
  base: PresetId;
  /** The face the file is mainly about (T3's `appearance`); the editor opens on it. */
  appearance: FaceMode;
  faces: Partial<Record<FaceMode, ThemeFace>>;
  /** Sanitized CSS from a T3 theme: allow-listed rules, not yet scoped. Never raw text. */
  css: string;
};

export type ThemeError = {
  code: "too-big" | "not-json" | "not-theme" | "unsafe" | "newer" | "bad-colour" | "no-colours" | "too-many";
  title: string;
  detail: string;
};

/** What a file brought in and what was done to it, for the import summary. */
export type ImportReport = {
  /** Colours Kinbot uses. */
  mapped: number;
  /** T3-only colours kept as they are, so the export loses nothing. */
  kept: number;
  /** Colour keys that are in no list, and were left out. */
  dropped: string[];
  /** Colours that were valid but a form Kinbot cannot check (a colour name, color-mix()), left out. */
  unreadable: string[];
  /** Faces in the file. */
  faces: FaceMode[];
  /** Labels of the colours changed so they can be read; filled by `makeReadable`. */
  fixed: string[];
  cssKept: boolean;
  cssRemoved: string[];
};

export type ParseResult =
  { ok: true; theme: KinbotTheme; report: ImportReport; source: "t3" | "kinbot" } | { ok: false; error: ThemeError };

const refuse = (code: ThemeError["code"], title: string, detail: string): ParseResult => ({
  ok: false,
  error: { code, title, detail },
});

const KEY_SHAPE = /^[a-zA-Z][a-zA-Z0-9]{0,63}$/;
const BANNED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const kb = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;

/** The refusal for a file of this many bytes, which `parseTheme` also gives; a caller that will not read the file at all uses it. */
export function tooBigError(bytes: number): ThemeError {
  return {
    code: "too-big",
    title: "That file is too big",
    detail: `${kb(bytes)}. A theme is up to ${kb(MAX_FILE_BYTES)}.`,
  };
}

/** A theme id from a name, the way T3 Code makes one; a name with no letters gets a short hash. */
export function themeIdFromName(name: string): string {
  const text = name.trim().normalize("NFC").toLowerCase();
  const slug = text
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  const base = slug || (text ? `theme-${hash(text)}` : "custom-theme");
  return usableId(base) ? base : `${base.slice(0, 44)}-theme`;
}

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return (h >>> 0).toString(36);
}

/** `base`, or `base-2`, `base-3`… until `taken` does not hold it. */
export function uniqueId(base: string, taken: (id: string) => boolean): string {
  let id = base;
  for (let n = 2; taken(id) && n < 1000; n += 1) id = `${base.slice(0, 48 - String(n).length - 1)}-${n}`;
  return id;
}

/** Removes trailing commas (T3 Code's reader allows them), leaving strings alone. One forward pass: no slicing of what follows. */
function lenient(text: string): string {
  const out: string[] = [];
  let quote = false;
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === '"') quote = false;
      continue;
    }
    if (ch === '"') quote = true;
    else if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j += 1;
      if (text[j] === "}" || text[j] === "]") {
        out.push(text.slice(from, i));
        from = i + 1;
      }
    }
  }
  out.push(text.slice(from));
  return out.join("");
}

function hasBannedKey(value: unknown, depth = 0): boolean {
  if (depth > 8 || !value || typeof value !== "object") return false;
  for (const key of Object.keys(value)) {
    if (BANNED_KEYS.has(key)) return true;
    if (hasBannedKey((value as Record<string, unknown>)[key], depth + 1)) return true;
  }
  return false;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

type ColourVerdict = "ok" | "unreadable" | "unsafe";
const DANGEROUS = /[{};\\<>"'`@]|url\s*\(|var\s*\(|expression|javascript:|\/\*|image-set|-moz-binding/i;
function colourVerdict(value: unknown, supports?: (value: string) => boolean): ColourVerdict {
  if (typeof value !== "string" || value.length > 64) return "unsafe";
  if (DANGEROUS.test(value)) return "unsafe";
  return isSafeColor(value, supports) ? "ok" : "unreadable";
}

type Collected =
  { face: ThemeFace; mapped: number; kept: number; dropped: string[]; unreadable: string[] } | ThemeError;

/** One face's colour map (a T3 `colors` or `variants.x` object) into roles and extras. */
function readFace(entries: Record<string, unknown>, where: string, supports?: (value: string) => boolean): Collected {
  const face: ThemeFace = { roles: {}, extra: {} };
  const dropped: string[] = [];
  const unreadable: string[] = [];
  let mapped = 0;
  let kept = 0;
  for (const [key, value] of Object.entries(entries)) {
    if (!KEY_SHAPE.test(key) || !KNOWN_KEYS.has(key)) {
      dropped.push(key.slice(0, 64));
      continue;
    }
    const verdict = colourVerdict(value, supports);
    if (verdict === "unsafe")
      return {
        code: "bad-colour",
        title: "A colour in this file isn't safe",
        detail: `“${key}” in ${where} isn't a plain colour. Kinbot only reads hex, rgb, hsl and oklch colours.`,
      };
    if (verdict === "unreadable") {
      unreadable.push(key);
      continue;
    }
    const role = roleForKey(key);
    if (role) {
      face.roles[role] = value as string;
      mapped += 1;
    } else {
      face.extra[key] = value as string;
      kept += 1;
    }
  }
  return { face, mapped, kept, dropped, unreadable };
}

export type ParseOptions = { fallbackName?: string; supports?: (value: string) => boolean };

/** Reads a theme file: T3 Code's format, with Kinbot's own `kinbot` block when it has one. */
export function parseTheme(input: string | unknown, options: ParseOptions = {}): ParseResult {
  let data: unknown = input;
  if (typeof input === "string") {
    const bytes = new TextEncoder().encode(input).length;
    if (bytes > MAX_FILE_BYTES) return { ok: false, error: tooBigError(bytes) };
    try {
      data = JSON.parse(input);
    } catch {
      try {
        data = JSON.parse(lenient(input));
      } catch {
        return refuse("not-json", "This isn't a theme file", "It isn't JSON, so it has no colours Kinbot knows.");
      }
    }
  }
  if (!isRecord(data)) return refuse("not-theme", "This isn't a theme file", "It has no colours Kinbot knows.");
  if (hasBannedKey(data))
    return refuse("unsafe", "This file isn't safe to read", "It has names Kinbot never accepts, so it was not read.");
  if (data.version !== undefined && data.version !== 1)
    return refuse(
      "newer",
      "Made by a newer version",
      `Theme format v${String(data.version).slice(0, 8)}. Update Kinbot to read it.`,
    );
  const kinbot = isRecord(data.kinbot) ? data.kinbot : null;
  if (kinbot && typeof kinbot.format === "number" && kinbot.format > THEME_FORMAT)
    return refuse("newer", "Made by a newer Kinbot", `Theme format v${kinbot.format}. Update Kinbot to read it.`);

  const appearance: FaceMode = data.appearance === "light" ? "light" : "dark";
  const other: FaceMode = appearance === "light" ? "dark" : "light";
  const faces: Partial<Record<FaceMode, ThemeFace>> = {};
  const report: ImportReport = {
    mapped: 0,
    kept: 0,
    dropped: [],
    unreadable: [],
    faces: [],
    fixed: [],
    cssKept: false,
    cssRemoved: [],
  };

  const principal: Record<string, unknown> = {};
  for (const key of ["canvas", "accent"] as const) if (data[key] !== undefined) principal[key] = data[key];
  if (data.colors !== undefined) {
    if (!isRecord(data.colors))
      return refuse("not-theme", "This isn't a theme file", "Its colours are not a list of names and colours.");
    Object.assign(principal, data.colors);
  }
  const variants = data.variants;
  if (variants !== undefined && !isRecord(variants))
    return refuse("not-theme", "This isn't a theme file", "Its variants are not a list.");
  const otherEntries = isRecord(variants) ? variants[other] : undefined;
  if (otherEntries !== undefined && !isRecord(otherEntries))
    return refuse("not-theme", "This isn't a theme file", "Its variants are not a list of colours.");
  // T3 Code lets `variants` hold the principal face too; the top-level colours win there.
  const sameEntries = isRecord(variants) ? variants[appearance] : undefined;
  const sources: [FaceMode, Record<string, unknown>][] = [];
  if (Object.keys(principal).length || isRecord(sameEntries))
    sources.push([appearance, { ...(isRecord(sameEntries) ? sameEntries : {}), ...principal }]);
  if (isRecord(otherEntries)) sources.push([other, otherEntries]);

  for (const [mode, entries] of sources) {
    const read = readFace(entries, `the ${mode} colours`, options.supports);
    if ("code" in read) return { ok: false, error: read };
    faces[mode] = read.face;
    report.mapped += read.mapped;
    report.kept += read.kept;
    report.dropped.push(...read.dropped);
    report.unreadable.push(...read.unreadable);
    if (read.mapped + read.kept) report.faces.push(mode);
  }
  if (!report.faces.length) return refuse("no-colours", "This isn't a theme file", "It has no colours Kinbot knows.");

  const rawName = typeof data.name === "string" ? data.name : "";
  const name = plainText(rawName).slice(0, MAX_NAME) || (options.fallbackName ?? "Imported theme");
  const idGiven = typeof data.id === "string" && isThemeId(data.id) ? data.id : null;
  const base = isPresetId(kinbot?.base) ? kinbot.base : DEFAULT_PRESET;

  let css = "";
  if (typeof data.css === "string" && data.css.trim()) {
    const result = sanitizeCss(data.css.slice(0, MAX_CSS_INPUT + 1));
    css = cssToText(result.rules);
    report.cssKept = result.rules.length > 0;
    // Custom properties on the root that name a colour role become that role's colour, so the contrast check sees them;
    // the rest are dropped. A colour the file's own colours already set wins.
    const own = faces[appearance] ?? (faces[appearance] = { roles: {}, extra: {} });
    let gained = 0;
    for (const [variable, value] of Object.entries(result.variables)) {
      const role = ROLES.find((r) => (r.vars as readonly string[]).includes(variable));
      if (role && colourVerdict(value, options.supports) === "ok") {
        if (!own.roles[role.id]) {
          own.roles[role.id] = value;
          gained += 1;
        }
      } else result.removed.push({ kind: "property", detail: name });
    }
    if (gained) report.mapped += gained;
    report.cssRemoved = describeRemoved(result.removed);
    if (!report.faces.includes(appearance) && gained) report.faces.push(appearance);
  }
  const theme: KinbotTheme = {
    id: idGiven ?? themeIdFromName(name),
    name,
    base,
    appearance: faces[appearance] ? appearance : other,
    faces,
    css,
  };
  if (themeBytes(theme) > MAX_THEME_BYTES) {
    theme.css = "";
    report.cssKept = false;
    report.cssRemoved.push("the part that was too long");
    if (themeBytes(theme) > MAX_THEME_BYTES)
      return refuse("too-big", "That theme is too big", `A theme is up to ${kb(MAX_THEME_BYTES)} once it is read.`);
  }
  return { ok: true, theme, report, source: kinbot ? "kinbot" : "t3" };
}

/** Direction overrides and isolates and the zero-width marks: they can make a name read as another, so they go. */
const isBidi = (code: number) =>
  (code >= 0x202a && code <= 0x202e) ||
  (code >= 0x2066 && code <= 0x2069) ||
  code === 0x200e ||
  code === 0x200f ||
  code === 0x061c ||
  code === 0x200b ||
  code === 0x200c ||
  code === 0x200d ||
  code === 0xfeff;

/** A name as one line of plain text: control characters and line breaks become spaces, direction tricks are removed. */
export function plainText(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (isBidi(code)) continue;
    out += code < 32 || (code >= 127 && code < 160) || code === 0x2028 || code === 0x2029 ? " " : ch;
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Text without its direction marks and zero-width characters, spaces and breaks as they are: for code and for what is copied. */
export function withoutDirectionMarks(text: string): string {
  let out = "";
  for (const ch of text) if (!isBidi(ch.codePointAt(0) ?? 0)) out += ch;
  return out.length === text.length ? text : out;
}

/** A line of plain text with its spaces and tabs kept (indentation): control characters become spaces, direction tricks are removed. */
export function plainLine(text: string): string {
  let out = "";
  for (const ch of withoutDirectionMarks(text)) {
    const code = ch.codePointAt(0) ?? 0;
    out += (code < 32 && code !== 9) || (code >= 127 && code < 160) ? " " : ch;
  }
  return out.trimEnd();
}

const asHex = (value: string) => {
  const c = parseColor(value);
  return c ? toHex({ ...c, a: 1 }).slice(0, 7) : value;
};

const mapFace = (face: ThemeFace): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [id, value] of Object.entries(face.roles)) if (value) out[roleOf(id)?.t3 ?? id] = value;
  for (const [key, value] of Object.entries(face.extra)) out[key] = value;
  return out;
};

/** The theme as a T3 Code theme file (version 1) with Kinbot's block; T3 keeps what it does not use. */
export function exportTheme(theme: KinbotTheme): Record<string, unknown> {
  const out: Record<string, unknown> = { version: 1, name: theme.name, appearance: theme.appearance };
  const main = theme.faces[theme.appearance];
  if (main) {
    const colors = mapFace(main);
    // T3 Code takes the two seed colours as hex at the top; everything else goes in `colors`.
    if (colors.canvas) out.canvas = asHex(colors.canvas);
    if (colors.accent) out.accent = asHex(colors.accent);
    delete colors.canvas;
    delete colors.accent;
    if (Object.keys(colors).length) out.colors = colors;
  }
  const otherMode: FaceMode = theme.appearance === "light" ? "dark" : "light";
  const otherFace = theme.faces[otherMode];
  if (otherFace) out.variants = { [otherMode]: mapFace(otherFace) };
  if (theme.css) out.css = theme.css;
  out.kinbot = { format: THEME_FORMAT, base: theme.base };
  return out;
}

export const exportText = (theme: KinbotTheme) => `${JSON.stringify(exportTheme(theme), null, 2)}\n`;

/** What the theme weighs as the bytes that would be written (UTF-8), which is what the 64 KB cap is about. */
export const themeBytes = (theme: KinbotTheme) => new TextEncoder().encode(exportText(theme)).length;

/** A theme file name: `<id>.json`. */
export const themeFileName = (theme: Pick<KinbotTheme, "id" | "name">) =>
  `${isThemeId(theme.id) ? theme.id : themeIdFromName(theme.name)}.json`;

// ---- Resolution ----

/** The base preset's colours for a face, and the preset that actually supplies them (AMOLED and Graphite lend Midnight's light face). */
export function baseFace(theme: Pick<KinbotTheme, "base">, mode: FaceMode) {
  return presetFace(theme.base, mode);
}

/** The colours of one face as the app shows them. A face the theme lacks is its base preset's own. */
export function resolveFace(theme: KinbotTheme, mode: FaceMode): RoleValues {
  const base = baseFace(theme, mode).roles;
  const face = theme.faces[mode];
  return face ? resolveRoles(base, face.roles, mode) : base;
}

export type FaceCheck = ReturnType<typeof checkRoles>;
export const checkFace = (theme: KinbotTheme, mode: FaceMode): FaceCheck => checkRoles(resolveFace(theme, mode));

/** Whether the theme may be saved: no pair that blocks, in any face it has. */
export function saveBlockers(theme: KinbotTheme): { mode: FaceMode; role: RoleId; ratio: number }[] {
  return (["dark", "light"] as const).flatMap((mode) =>
    theme.faces[mode] ? blockers(checkFace(theme, mode)).map((r) => ({ mode, role: r.subject, ratio: r.ratio })) : [],
  );
}

const labelOf = (id: string) => ROLES.find((r) => r.id === id)?.label ?? id;

/**
 * The backgrounds a rule reads against, moved toward the canvas until its text can be fixed: black or white always reads on
 * the canvas alone, so when no text colour reads on every background it is the backgrounds that give way.
 */
function relaxBackgrounds(resolved: RoleValues, subject: RoleId): { roles: RoleOverrides; fix: string } | null {
  const passes = (roles: RoleValues) => checkRoles(roles).find((r) => r.subject === subject)?.level === "ok";
  const rule = CONTRAST_RULES.find((r) => r.subject === subject);
  const canvas = parseColor(resolved.canvas);
  if (!rule || !canvas) return null;
  for (const t of [0.25, 0.5, 0.75, 1]) {
    const roles: RoleOverrides = {};
    for (const key of rule.against) {
      const c = parseColor(resolved[key]);
      if (key !== "canvas" && c) roles[key] = toHex(mix(c, canvas, t));
    }
    const moved = { ...resolved, ...roles } as RoleValues;
    // The text may already read once the backgrounds have come back toward the canvas; else it is moved too.
    const fix = passes(moved) ? resolved[subject] : fixRole(moved, subject);
    if (fix) return { roles, fix };
  }
  return null;
}

/**
 * Imports repair, they don't refuse: every colour that fails a rule is moved the least it takes to pass, written into the
 * face as a hand-set colour, and named in the report ("3 made readable: Muted text, Text on accent"). The text moves first;
 * when no text colour reads on all the backgrounds, the backgrounds move toward the canvas too. What comes out never blocks Save.
 */
export function makeReadable(theme: KinbotTheme): { theme: KinbotTheme; fixed: string[] } {
  const next: KinbotTheme = { ...theme, faces: { ...theme.faces } };
  const fixed: string[] = [];
  for (const mode of ["dark", "light"] as const) {
    const face = theme.faces[mode];
    if (!face) continue;
    const roles: RoleOverrides = { ...face.roles };
    let resolved = resolveRoles(baseFace(theme, mode).roles, roles, mode);
    // Fixing one role can move a pair another rule reads, so a few passes.
    for (let pass = 0; pass < 4; pass += 1) {
      for (const result of checkRoles(resolved)) {
        if (result.level === "ok") continue;
        let fix = fixRole(resolved, result.subject);
        let moved: RoleOverrides = {};
        if (!fix) {
          const relaxed = relaxBackgrounds(resolved, result.subject);
          if (!relaxed) continue;
          ({ fix, roles: moved } = relaxed);
        }
        Object.assign(roles, moved, { [result.subject]: fix });
        // Read again from the roles, not patched: a colour such as the accent also moves the roles worked out from it.
        resolved = resolveRoles(baseFace(theme, mode).roles, roles, mode);
        for (const id of [result.subject, ...Object.keys(moved)])
          if (!fixed.includes(labelOf(id))) fixed.push(labelOf(id));
      }
    }
    next.faces[mode] = { roles, extra: face.extra };
  }
  return { theme: next, fixed };
}

/** The face colours that differ from the base preset: what is set on the page, as `--var: value`. */
export function themeVars(theme: KinbotTheme, mode: FaceMode): Record<string, string> {
  const base = baseFace(theme, mode).roles;
  if (!theme.faces[mode]) return {};
  const resolved = resolveFace(theme, mode);
  const vars: Record<string, string> = {};
  for (const role of ROLES) {
    const value = resolved[role.id];
    if (value === base[role.id]) continue;
    for (const name of role.vars) vars[name] = value;
  }
  // A soft fill of the button colour, which the stylesheet writes by hand in each preset.
  if (resolved.messageAction !== base.messageAction) {
    const c = parseColor(resolved.messageAction);
    if (c) vars["--pill-soft"] = toHex({ ...c, a: 0.14 });
  }
  return vars;
}

/** A theme whose only job is to hold a preset's colours: the starting point of "New theme" and "Duplicate". */
export function newTheme(name: string, base: PresetId, mode: FaceMode, id = themeIdFromName(name)): KinbotTheme {
  return { id, name, base, appearance: mode, faces: { [mode]: { roles: {}, extra: {} } }, css: "" };
}

export { PRESET_IDS, blockers, warnings, fixRole };
export type { CssRemoved };

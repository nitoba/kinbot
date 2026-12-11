// From two colours to a whole face, and the reading-contrast rules (issue #118).
// `deriveRoles` follows T3 Code's "two colours, the rest derived": lightness steps from the canvas, tinted by the accent.
// `checkRoles` applies the WCAG rules of docs/design (4.5:1 for text, 3:1 for hints and edges); `fixRole` is the "Fix" button.
import {
  composite,
  contrastRatio,
  luminance,
  mix,
  nearestReadable,
  oklchToRgb,
  parseColor,
  readableOn,
  rgbToOklch,
  toHex,
  type Rgb,
} from "./theme-color.mts";
import type { FaceMode } from "./theme-presets.mts";
import type { RoleId, RoleOverrides, RoleValues } from "./theme-roles.mts";

const hex = (c: Rgb) => toHex(c);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const WHITE: Rgb = { r: 255, g: 255, b: 255, a: 1 };
const FALLBACK_ACCENT: Rgb = { r: 168, g: 67, b: 112, a: 1 };

const isDarkColor = (c: Rgb) => luminance(c) < 0.179;

/** The least of `fg` mixed into the backgrounds that reaches `target` contrast on every one of them (binary search). */
function mixToContrast(bgs: readonly Rgb[], fg: Rgb, target: number): Rgb {
  const base = bgs[0];
  const at = (t: number) => mix(base, fg, t);
  const ok = (c: Rgb) => bgs.every((bg) => contrastRatio(c, bg) >= target);
  if (!ok(fg)) return fg;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 14; i += 1) {
    const mid = (lo + hi) / 2;
    if (ok(at(mid))) hi = mid;
    else lo = mid;
  }
  return at(hi);
}

/** The roles that follow the accent alone, so an accent change need not touch the neutrals. */
export const ACCENT_ROLES: readonly RoleId[] = ["accent", "messageAction", "messageActionForeground", "focus"];

/** Every role worked out from a background and an accent, for one face. */
export function deriveRoles(canvasValue: string, accentValue: string, mode: FaceMode): RoleValues {
  const dark = mode === "dark";
  const canvas = composite(
    parseColor(canvasValue) ?? (dark ? { r: 24, g: 15, b: 27, a: 1 } : { r: 250, g: 245, b: 250, a: 1 }),
    WHITE,
  );
  const accent = composite(parseColor(accentValue) ?? FALLBACK_ACCENT, canvas);
  const c0 = rgbToOklch(canvas);
  const a0 = rgbToOklch(accent);
  const hue = a0.c < 0.02 ? c0.h : a0.h;
  // Quieter than T3 Code's tint: the neutrals lean toward the accent without turning into it.
  const tint = Math.min(0.022, Math.max(0.006, a0.c * 0.08));

  // The text goes light on a dark canvas and dark on a light one, and the surfaces step toward the text, `k` of the way.
  // A canvas in the middle cannot have both: its surfaces would spread the backgrounds too far apart for any one text colour
  // to read on all of them. So the steps are shortened (down to none) until the text reads at 4.7:1 on every background.
  const layout = (side: "light" | "dark", k: number) => {
    const sign = side === "light" ? 1 : -1;
    // Near black a step of lightness can't be seen: a black page's surfaces step from a dark grey.
    const from = side === "light" ? Math.max(c0.l, 0.1) : c0.l;
    // With no steps at all every background is the canvas itself, so only the canvas has to be read on.
    const step = (offset: number, chroma = tint): Rgb =>
      k === 0 ? canvas : oklchToRgb({ l: clamp(from + sign * offset * k, 0.05, 0.98), c: chroma, h: hue });
    const sidebar = step(0.045, tint * 1.4);
    const surface = step(0.015);
    const raised = step(0.075);
    const reading = [canvas, sidebar, surface, raised];
    const seed = oklchToRgb({ l: side === "light" ? 0.95 : 0.2, c: Math.min(0.035, a0.c * 0.25), h: hue });
    const text = mixToContrast(reading, seed, 7);
    const worst = Math.min(...reading.map((bg) => contrastRatio(text, bg)));
    return { side, step, sidebar, surface, raised, reading, text, worst };
  };
  const natural = isDarkColor(canvas) ? "light" : "dark";
  const other = natural === "light" ? "dark" : "light";
  let laid = layout(natural, 0);
  search: for (const k of [1, 0.75, 0.5, 0.25]) {
    for (const side of [natural, other] as const) {
      const candidate = layout(side, k);
      if (candidate.worst >= 4.7) {
        laid = candidate;
        break search;
      }
    }
  }
  const { step, sidebar, surface, raised, reading } = laid;
  // A canvas in the very middle has no tinted text that reads on it: plain black or white does, always.
  const text = laid.worst >= 4.6 ? laid.text : readableOn(canvas);
  const isDark = laid.worst >= 4.6 ? laid.side === "light" : luminance(text) > 0.5;
  // Above the cards and dialogs it sits in: under them, every tile and field in a card came out darker than the card.
  const inset = step(0.11);
  const textMuted = mixToContrast(reading, text, 4.8);
  const textSubtle = mixToContrast([canvas], text, 3.6);
  const placeholder = mixToContrast([canvas], text, 3.2);
  const messageSurface = step(isDark ? 0.16 : 0.1, Math.min(0.06, a0.c * 0.3));
  const messageForeground = nearestReadable(text, [messageSurface], 4.6) ?? readableOn(messageSurface);

  const base = isDark
    ? {
        error: "#fb414a",
        errorText: "#ff6467",
        warning: "#fe9a00",
        warningText: "#ffb900",
        success: "#3be39a",
        successText: "#3be39a",
      }
    : {
        error: "#fb2c36",
        errorText: "#c10007",
        warning: "#fe9a00",
        warningText: "#bb4d00",
        success: "#2f9e63",
        successText: "#007a45",
      };
  const state = (fill: string, ink: string) => {
    const f = parseColor(fill) as Rgb;
    const tintOver = mix(canvas, f, isDark ? 0.16 : 0.08);
    const foreground = nearestReadable(parseColor(ink) as Rgb, [tintOver, canvas], 4.6) ?? readableOn(canvas);
    return { fill: f, surface: tintOver, foreground };
  };
  const error = state(base.error, base.errorText);
  const warning = state(base.warning, base.warningText);
  const success = state(base.success, base.successText);

  return {
    canvas: hex(canvas),
    app: hex(canvas),
    sidebar: hex(sidebar),
    surface: hex(surface),
    surfaceRaised: hex(raised),
    surfaceInset: hex(inset),
    hover: hex(step(isDark ? 0.08 : 0.06, Math.min(0.03, a0.c * 0.15))),
    active: hex(step(isDark ? 0.12 : 0.09, Math.min(0.035, a0.c * 0.18))),
    text: hex(text),
    textMuted: hex(textMuted),
    textSubtle: hex(textSubtle),
    placeholder: hex(placeholder),
    border: hex(step(isDark ? 0.16 : 0.12, Math.min(0.03, a0.c * 0.15))),
    input: hex(step(isDark ? 0.21 : 0.16, Math.min(0.03, a0.c * 0.15))),
    accent: hex(accent),
    messageAction: hex(accent),
    messageActionForeground: hex(readableOn(accent)),
    focus: hex(nearestReadable(accent, [canvas], 3) ?? accent),
    messageSurface: hex(messageSurface),
    messageForeground: hex(messageForeground),
    warning: hex(warning.fill),
    warningForeground: hex(warning.foreground),
    warningSurface: hex(warning.surface),
    error: hex(error.fill),
    errorForeground: hex(error.foreground),
    errorSurface: hex(error.surface),
    success: hex(success.fill),
    successForeground: hex(success.foreground),
    successSurface: hex(success.surface),
  };
}

/** The roles a theme may not make see-through: every background, and the fills of buttons, messages and states. */
export const OPAQUE_ROLES: readonly RoleId[] = [
  "canvas",
  "app",
  "sidebar",
  "surface",
  "surfaceRaised",
  "surfaceInset",
  "accent",
  "messageAction",
  "messageSurface",
  "warning",
  "error",
  "success",
  "warningSurface",
  "errorSurface",
  "successSurface",
];

/** What the face's colours come to: a preset's, then what two colours work out, then what was set by hand. */
export function resolveRoles(preset: RoleValues, overrides: RoleOverrides, mode: FaceMode): RoleValues {
  const out: RoleValues = { ...preset };
  if (overrides.canvas || overrides.accent) {
    const derived = deriveRoles(overrides.canvas ?? preset.canvas, overrides.accent ?? preset.accent, mode);
    // A background re-works every neutral; an accent alone only the roles that follow it.
    const keys = overrides.canvas ? (Object.keys(derived) as RoleId[]) : ACCENT_ROLES;
    for (const key of keys) out[key] = derived[key];
  }
  for (const [key, value] of Object.entries(overrides) as [RoleId, string][]) if (value) out[key] = value;
  // What a theme sets for a background or a fill is made opaque, laid over the canvas it sits on: a transparent surface would
  // show what is behind the approval card, and the contrast check reads the colour as it is drawn.
  const canvas = composite(parseColor(out.canvas) ?? WHITE, composite(parseColor(preset.canvas) ?? WHITE, WHITE));
  for (const key of OPAQUE_ROLES) {
    const value = overrides[key];
    const c = value ? parseColor(value) : null;
    if (c && c.a < 0.999)
      out[key] = toHex(composite(c, key === "canvas" ? composite(parseColor(preset.canvas) ?? WHITE, WHITE) : canvas));
  }
  return out;
}

// ---- Contrast rules ----

export type Level = "ok" | "warn" | "block";
export type ContrastRule = { subject: RoleId; against: readonly RoleId[]; min: number; level: "warn" | "block" };

const READING = ["canvas", "surface", "surfaceRaised", "sidebar"] as const;
export const CONTRAST_RULES: readonly ContrastRule[] = [
  { subject: "text", against: READING, min: 4.5, level: "block" },
  { subject: "textMuted", against: READING, min: 4.5, level: "warn" },
  { subject: "textSubtle", against: ["canvas"], min: 3, level: "warn" },
  { subject: "placeholder", against: ["canvas"], min: 3, level: "warn" },
  { subject: "messageActionForeground", against: ["messageAction"], min: 4.5, level: "block" },
  { subject: "messageForeground", against: ["messageSurface"], min: 4.5, level: "block" },
  { subject: "warningForeground", against: ["canvas", "warningSurface"], min: 4.5, level: "warn" },
  { subject: "errorForeground", against: ["canvas", "errorSurface"], min: 4.5, level: "warn" },
  { subject: "successForeground", against: ["canvas", "successSurface"], min: 4.5, level: "warn" },
  { subject: "focus", against: ["canvas"], min: 3, level: "warn" },
  { subject: "accent", against: ["canvas"], min: 3, level: "warn" },
];

export type ContrastResult = {
  subject: RoleId;
  level: Level;
  /** The lowest ratio of the rule's pairs. */
  ratio: number;
  min: number;
  /** The background the lowest ratio is against. */
  worst: RoleId;
};

/** A background as it looks: a translucent one is laid over the canvas, which is what is behind it in the app. */
function solid(roles: RoleValues, key: RoleId): Rgb {
  const canvas = composite(parseColor(roles.canvas) ?? WHITE, WHITE);
  if (key === "canvas") return canvas;
  return composite(parseColor(roles[key]) ?? canvas, canvas);
}

export function checkRoles(roles: RoleValues): ContrastResult[] {
  return CONTRAST_RULES.map((rule) => {
    const fg = parseColor(roles[rule.subject]);
    let ratio = Number.POSITIVE_INFINITY;
    let worst: RoleId = rule.against[0];
    for (const key of rule.against) {
      const back = solid(roles, key);
      const r = fg ? contrastRatio(fg, back) : 1;
      if (r < ratio) [ratio, worst] = [r, key];
    }
    return { subject: rule.subject, ratio, min: rule.min, worst, level: ratio >= rule.min ? "ok" : rule.level };
  });
}

/** One role's contrast, for its row: the worst of its rules. */
export function contrastFor(results: readonly ContrastResult[], role: RoleId): ContrastResult | undefined {
  return results.find((r) => r.subject === role);
}

/** The colour "Make it readable" and "Fix" propose for a role, or null when it already reads or nothing can. */
export function fixRole(roles: RoleValues, role: RoleId): string | null {
  const rule = CONTRAST_RULES.find((r) => r.subject === role);
  if (!rule) return null;
  const fg = parseColor(roles[role]);
  if (!fg) return null;
  const backs = rule.against.map((key) => solid(roles, key));
  if (backs.every((b) => contrastRatio(fg, b) >= rule.min)) return null;
  // A little over the line, so rounding on screen never shows 4.4 after a fix.
  const next = nearestReadable(fg, backs, rule.min + 0.05) ?? nearestReadable(fg, backs, rule.min);
  return next ? toHex(next) : null;
}

export const blockers = (results: readonly ContrastResult[]) => results.filter((r) => r.level === "block");
export const warnings = (results: readonly ContrastResult[]) => results.filter((r) => r.level === "warn");

// fork: the ten colour presets as data (issue #118). index.css is what paints the app; this mirrors it so a theme can start
// from a preset, a thumbnail can draw one, and every preset can be held to the contrast rules in a test. The values are
// copied from the CSS blocks (web/tests/fork-theme-presets.test.mts checks the literal ones against the stylesheet).
import { mix, parseColor, toHex, type Rgb } from "./fork-theme-color.mts";
import type { RoleValues } from "./fork-theme-roles.mts";

export const PRESET_IDS = [
  "kinbot",
  "amoled",
  "graphite",
  "midnight",
  "t3",
  "t3-chat",
  "grove",
  "ocean",
  "ember",
  "iris",
] as const;
export type PresetId = (typeof PRESET_IDS)[number];
export const DEFAULT_PRESET: PresetId = "kinbot";
export type FaceMode = "light" | "dark";

export const PRESET_LABELS: Record<PresetId, string> = {
  kinbot: "Kinbot graphite",
  amoled: "AMOLED",
  graphite: "Graphite",
  midnight: "Midnight",
  t3: "T3",
  "t3-chat": "T3 Chat",
  grove: "Grove",
  ocean: "Ocean",
  ember: "Ember",
  iris: "Iris",
};

export const isPresetId = (value: unknown): value is PresetId => PRESET_IDS.includes(value as PresetId);

type Tokens = Record<string, string>;

// :root and .dark in index.css, with fork.css's role defaults.
const LIGHT: Tokens = {
  "bg-app": "#f9f8fd",
  "bg-sidebar": "#f2f0fb",
  "bg-chat": "#fdfcff",
  "bg-details": "#ffffff",
  "bg-elevated": "#ffffff",
  "bg-hover": "#1b18300f",
  "bg-active": "#1b183014",
  "bg-card": "#1b18300a",
  "bg-card-inner": "#ffffff",
  "bubble-bot": "#eeecf8",
  "bubble-user": "#1b1830",
  "bubble-user-fg": "#ffffff",
  fg: "#1b1830",
  "fg-muted": "#1b1830ad",
  "fg-faint": "#1b183066",
  border: "#1b183014",
  "border-strong": "#1b183024",
  accent: "#1b1830",
  pill: "#1b1830",
  "pill-fg": "#ffffff",
  danger: "#e5484d",
  success: "#3fa45b",
  focus: "#0063d1",
  warn: "#e08a00",
  "warn-text": "#9a5b00",
  "danger-text": "#c21a2e",
  "success-text": "#007442",
};
const DARK: Tokens = {
  ...LIGHT,
  "bg-app": "#121020",
  "bg-sidebar": "#0e0c17",
  "bg-chat": "#131122",
  "bg-details": "#131122",
  "bg-elevated": "#211d33",
  "bg-hover": "#f2f0fb0f",
  "bg-active": "#f2f0fb14",
  "bg-card": "#f2f0fb0a",
  "bg-card-inner": "#f2f0fb0a",
  "bubble-bot": "#1f1b30",
  "bubble-user": "#34313f",
  "bubble-user-fg": "#ffffff",
  fg: "#f2f0fb",
  "fg-muted": "#f2f0fba8",
  "fg-faint": "#f2f0fb61",
  border: "#f2f0fb12",
  "border-strong": "#f2f0fb21",
  accent: "#f2f0fb",
  pill: "#f2f0fb",
  "pill-fg": "#121020",
  focus: "#5ca8ff",
  warn: "#ffb020",
  "warn-text": "#ffc757",
  "danger-text": "#ff7a86",
  "success-text": "#3be39a",
};

type Face = Tokens;
const hand: Record<string, { dark?: Face; light?: Face }> = {
  kinbot: {
    light: {
      "bg-app": "#f0f0f3",
      "bg-sidebar": "#f0f0f3",
      "bg-chat": "#fcfcfd",
      "bg-details": "#fcfcfd",
      "bg-elevated": "#ffffff",
      "bg-hover": "#1c20240b",
      "bg-active": "#1c202413",
      "bg-card": "#ffffff",
      "bg-card-inner": "#f0f0f3",
      "bubble-bot": "#f0f0f3",
      "bubble-user": "#e2f5ef",
      "bubble-user-fg": "#1c2024",
      fg: "#1c2024",
      "fg-muted": "#60646c",
      "fg-faint": "#8b8d98",
      border: "#eeeef1",
      "border-strong": "#e0e1e6",
      accent: "#1c2024",
      danger: "#e5263c",
      pill: "#1c2024",
      "pill-fg": "#ffffff",
      warn: "#e08a00",
      "warn-text": "#a05500",
      "danger-text": "#d11a2e",
      "success-text": "#007542",
      "text-subtle": "#80838d",
      "text-placeholder": "#8b8d98",
    },
    dark: {
      "bg-app": "#0b0c0e",
      "bg-sidebar": "#0b0c0e",
      "bg-chat": "#111113",
      "bg-details": "#111113",
      "bg-elevated": "#18191b",
      "bg-hover": "#edeef00d",
      "bg-active": "#edeef014",
      "bg-card": "#18191b",
      "bg-card-inner": "#212225",
      "bubble-bot": "#18191b",
      "bubble-user": "#1e3a33",
      "bubble-user-fg": "#edeef0",
      fg: "#edeef0",
      "fg-muted": "#b0b4ba",
      "fg-faint": "#696e77",
      border: "#232528",
      "border-strong": "#2e3135",
      accent: "#edeef0",
      danger: "#ff4757",
      pill: "#edeef0",
      "pill-fg": "#111113",
      warn: "#ffb020",
      "warn-text": "#ffb547",
      "danger-text": "#ff6b78",
      "success-text": "#3be39a",
      "text-subtle": "#8b8f98",
      "text-placeholder": "#696e77",
    },
  },
  amoled: {
    dark: {
      "bg-app": "#000000",
      "bg-sidebar": "#000000",
      "bg-chat": "#000000",
      "bg-details": "#050505",
      "bg-elevated": "#121214",
      "bg-hover": "#ffffff0f",
      "bg-active": "#ffffff17",
      "bg-card": "#0e0e11",
      "bg-card-inner": "#161619",
      "bubble-bot": "#141417",
      "bubble-user": "#2a2a2e",
      "bubble-user-fg": "#ffffff",
      fg: "#f5f5f7",
      "fg-muted": "#f5f5f7a6",
      "fg-faint": "#f5f5f75e",
      border: "#ffffff14",
      "border-strong": "#ffffff26",
      accent: "#f5f5f7",
      pill: "#f5f5f7",
      "pill-fg": "#000000",
    },
  },
  graphite: {
    dark: {
      "bg-app": "#121212",
      "bg-sidebar": "#0e0e0e",
      "bg-chat": "#121212",
      "bg-details": "#121212",
      "bg-elevated": "#1f1f1f",
      "bg-hover": "#ffffff0d",
      "bg-active": "#ffffff13",
      "bg-card": "#1f1f1f",
      "bg-card-inner": "#272727",
      "bubble-bot": "#1f1f1f",
      "bubble-user": "#383838",
      "bubble-user-fg": "#f5f5f5",
      fg: "#f5f5f5",
      "fg-muted": "#a7a7a7",
      "fg-faint": "#707070",
      border: "#ffffff12",
      "border-strong": "#ffffff1c",
      accent: "#4d9bff",
      pill: "#f5f5f5",
      "pill-fg": "#0e0e0e",
    },
  },
  midnight: {
    light: { accent: "#5b55e0", pill: "#4f46c8", "pill-fg": "#ffffff", "bubble-user": "#4f46c8" },
    dark: {
      "bg-sidebar": "#0e0c17",
      "bg-chat": "#121020",
      "bg-details": "#121020",
      "bg-elevated": "#211d33",
      "bg-card": "#1b1830",
      "bg-card-inner": "#1f1b30",
      "bubble-bot": "#1f1b30",
      "bubble-user": "#4d45b8",
      accent: "#8c8ef2",
      pill: "#8c8ef2",
      "pill-fg": "#121020",
    },
  },
  t3: {
    light: {
      "bg-app": "#fcfcfc",
      "bg-sidebar": "#f4f4f5",
      "bg-chat": "#ffffff",
      "bg-details": "#ffffff",
      "bg-elevated": "#ffffff",
      "bg-hover": "#18181b0d",
      "bg-active": "#18181b14",
      "bg-card": "#f4f4f5",
      "bg-card-inner": "#ffffff",
      "bubble-bot": "#f4f4f5",
      "bubble-user": "#27272a",
      "bubble-user-fg": "#ffffff",
      fg: "#27272a",
      "fg-muted": "#52525b",
      "fg-faint": "#a1a1aa",
      border: "#e4e4e7",
      "border-strong": "#d4d4d8",
      accent: "#3b82f6",
      pill: "#27272a",
      "pill-fg": "#ffffff",
    },
    dark: {
      "bg-app": "#0a0a0a",
      "bg-sidebar": "#0a0a0a",
      "bg-chat": "#0a0a0a",
      "bg-details": "#111111",
      "bg-elevated": "#111111",
      "bg-hover": "#ffffff0d",
      "bg-active": "#ffffff14",
      "bg-card": "#141414",
      "bg-card-inner": "#191919",
      "bubble-bot": "#191919",
      "bubble-user": "#3f3f46",
      "bubble-user-fg": "#f5f5f5",
      fg: "#f5f5f5",
      "fg-muted": "#a3a3a3",
      "fg-faint": "#737373",
      border: "#262626",
      "border-strong": "#333333",
      accent: "#60a5fa",
      pill: "#f5f5f5",
      "pill-fg": "#0a0a0a",
    },
  },
};

// The five tinted presets share one structure (index.css): canvas, sidebar, surface, raised, text, muted, border, input, accent, message.
type Tint = [
  canvas: string,
  sidebar: string,
  surface: string,
  raised: string,
  text: string,
  muted: string,
  border: string,
  input: string,
  accent: string,
  message: string,
];
const tinted: Record<string, { light: Tint; dark: Tint }> = {
  "t3-chat": {
    light: [
      "oklch(0.982 0.010 326)",
      "oklch(0.929 0.031 323)",
      "oklch(0.972 0.013 322)",
      "oklch(0.988 0.005 326)",
      "oklch(0.326 0.116 325)",
      "oklch(0.495 0.191 355)",
      "oklch(0.924 0.021 328)",
      "oklch(0.852 0.056 337)",
      "oklch(0.592 0.218 1)",
      "oklch(0.927 0.038 333)",
    ],
    dark: [
      "oklch(0.228 0.020 307)",
      "oklch(0.186 0.019 322)",
      "oklch(0.267 0.020 312)",
      "oklch(0.280 0.022 310)",
      "oklch(0.981 0.004 301)",
      "oklch(0.880 0.031 343)",
      "oklch(0.300 0.018 302)",
      "oklch(0.340 0.029 344)",
      "oklch(0.72 0.19 4)",
      "oklch(0.40 0.05 309)",
    ],
  },
  grove: {
    light: [
      "oklch(0.972 0.005 157)",
      "oklch(0.936 0.015 164)",
      "oklch(0.972 0.005 157)",
      "oklch(0.949 0.004 159)",
      "oklch(0.222 0.035 329)",
      "oklch(0.522 0.015 326)",
      "oklch(0.865 0.013 167)",
      "oklch(0.830 0.016 168)",
      "oklch(0.523 0.112 158)",
      "oklch(0.891 0.026 165)",
    ],
    dark: [
      "oklch(0.261 0.022 163)",
      "oklch(0.310 0.033 161)",
      "oklch(0.261 0.022 163)",
      "oklch(0.363 0.017 165)",
      "oklch(0.990 0.008 326)",
      "oklch(0.737 0.004 187)",
      "oklch(0.457 0.044 161)",
      "oklch(0.520 0.050 161)",
      "oklch(0.796 0.133 157)",
      "oklch(0.470 0.067 159)",
    ],
  },
  ocean: {
    light: [
      "oklch(0.974 0.003 242)",
      "oklch(0.939 0.012 242)",
      "oklch(0.974 0.003 242)",
      "oklch(0.951 0.003 258)",
      "oklch(0.222 0.035 329)",
      "oklch(0.524 0.017 324)",
      "oklch(0.868 0.013 252)",
      "oklch(0.833 0.017 253)",
      "oklch(0.537 0.120 247)",
      "oklch(0.895 0.023 242)",
    ],
    dark: [
      "oklch(0.243 0.024 251)",
      "oklch(0.290 0.032 247)",
      "oklch(0.243 0.024 251)",
      "oklch(0.348 0.020 254)",
      "oklch(0.990 0.008 326)",
      "oklch(0.720 0.011 273)",
      "oklch(0.439 0.039 245)",
      "oklch(0.501 0.044 245)",
      "oklch(0.759 0.106 242)",
      "oklch(0.445 0.057 243)",
    ],
  },
  ember: {
    light: [
      "oklch(0.977 0.003 61)",
      "oklch(0.942 0.012 51)",
      "oklch(0.977 0.003 61)",
      "oklch(0.953 0.003 42)",
      "oklch(0.222 0.035 329)",
      "oklch(0.525 0.017 332)",
      "oklch(0.871 0.013 39)",
      "oklch(0.836 0.017 39)",
      "oklch(0.553 0.129 45)",
      "oklch(0.899 0.023 49)",
    ],
    dark: [
      "oklch(0.246 0.019 42)",
      "oklch(0.293 0.030 47)",
      "oklch(0.246 0.019 42)",
      "oklch(0.351 0.016 38)",
      "oklch(0.990 0.008 326)",
      "oklch(0.722 0.010 13)",
      "oklch(0.441 0.040 49)",
      "oklch(0.503 0.046 49)",
      "oklch(0.762 0.124 52)",
      "oklch(0.448 0.062 51)",
    ],
  },
  iris: {
    light: [
      "oklch(0.977 0.004 303)",
      "oklch(0.941 0.015 300)",
      "oklch(0.977 0.004 303)",
      "oklch(0.953 0.005 308)",
      "oklch(0.222 0.035 329)",
      "oklch(0.525 0.019 326)",
      "oklch(0.870 0.018 304)",
      "oklch(0.835 0.023 304)",
      "oklch(0.525 0.154 294)",
      "oklch(0.897 0.029 300)",
    ],
    dark: [
      "oklch(0.226 0.031 294)",
      "oklch(0.267 0.045 294)",
      "oklch(0.226 0.031 294)",
      "oklch(0.335 0.026 296)",
      "oklch(0.990 0.008 326)",
      "oklch(0.704 0.016 304)",
      "oklch(0.409 0.059 296)",
      "oklch(0.468 0.066 296)",
      "oklch(0.672 0.169 294)",
      "oklch(0.400 0.087 294)",
    ],
  },
};

const rgb = (value: string): Rgb => parseColor(value) ?? { r: 0, g: 0, b: 0, a: 1 };
/** `color-mix(in srgb, a n%, transparent)` as a hex with alpha. */
const faded = (value: string, percent: number) => toHex({ ...rgb(value), a: percent / 100 });

function tintedTokens(
  [canvas, sidebar, surface, raised, text, muted, border, input, accent, message]: Tint,
  mode: FaceMode,
): Tokens {
  const dark = mode === "dark";
  return {
    "bg-app": canvas,
    "bg-sidebar": sidebar,
    "bg-chat": canvas,
    "bg-details": surface,
    "bg-elevated": raised,
    "bg-hover": faded(text, 6),
    "bg-active": faded(text, 10),
    "bg-card": sidebar,
    "bg-card-inner": raised,
    "bubble-bot": dark ? raised : message,
    "bubble-user": dark ? message : accent,
    "bubble-user-fg": dark ? text : "#ffffff",
    fg: text,
    "fg-muted": muted,
    "fg-faint": faded(muted, 70),
    border,
    "border-strong": input,
    accent,
    pill: accent,
    "pill-fg": dark ? canvas : "#ffffff",
  };
}

const transparent = (c: Rgb, percent: number) => toHex({ ...c, a: percent / 100 });

/** The role values of one face of a preset, from its CSS tokens. */
export function rolesFromTokens(tokens: Tokens, mode: FaceMode): RoleValues {
  const t = tokens;
  const fg = rgb(t.fg);
  const danger = rgb(t.danger);
  const success = rgb(t.success);
  const warnSource = mode === "dark" ? "#ffb020" : "#ffb020";
  return {
    canvas: t["bg-chat"],
    app: t["bg-app"],
    sidebar: t["bg-sidebar"],
    surface: t["bg-card"],
    surfaceRaised: t["bg-elevated"],
    surfaceInset: t["bg-card-inner"],
    hover: t["bg-hover"],
    active: t["bg-active"],
    text: t.fg,
    textMuted: t["fg-muted"],
    textSubtle: t["text-subtle"] ?? toHex(mix({ ...fg, a: 0 }, fg, 0.58)),
    placeholder: t["text-placeholder"] ?? toHex(mix({ ...fg, a: 0 }, fg, mode === "dark" ? 0.42 : 0.52)),
    border: t.border,
    input: t["border-strong"],
    accent: t.accent,
    messageAction: t.pill,
    messageActionForeground: t["pill-fg"],
    focus: t.focus,
    messageSurface: t["bubble-user"],
    messageForeground: t["bubble-user-fg"],
    warning: t.warn,
    warningForeground: t["warn-text"],
    warningSurface: transparent(rgb(warnSource), mode === "dark" ? 13 : 14),
    error: t.danger,
    errorForeground: t["danger-text"],
    errorSurface: transparent(danger, 10),
    success: t.success,
    successForeground: t["success-text"],
    successSurface: transparent(success, 12),
  };
}

function build(): Record<PresetId, Partial<Record<FaceMode, RoleValues>>> {
  const out = {} as Record<PresetId, Partial<Record<FaceMode, RoleValues>>>;
  for (const id of PRESET_IDS) {
    const faces: Partial<Record<FaceMode, RoleValues>> = {};
    for (const mode of ["dark", "light"] as const) {
      const base = mode === "dark" ? DARK : LIGHT;
      let own: Face | undefined = hand[id]?.[mode];
      if (tinted[id]) own = tintedTokens(tinted[id][mode], mode);
      // Midnight's light face and dark face are changes on the base; every other preset names the colours itself.
      if (id === "midnight" && mode === "light") own = { ...LIGHT, ...hand.midnight.light };
      if (!own) continue;
      faces[mode] = rolesFromTokens({ ...base, ...own }, mode);
    }
    out[id] = faces;
  }
  return out;
}

/** Every preset's faces as Kinbot roles. AMOLED and Graphite have only a dark face. */
export const PRESET_FACES = build();

/** The face a preset shows in a mode; a preset with no light face (AMOLED, Graphite) shows Midnight's, as the app does. */
export function presetFace(id: PresetId, mode: FaceMode): { roles: RoleValues; from: PresetId } {
  const own = PRESET_FACES[id][mode];
  if (own) return { roles: own, from: id };
  return { roles: PRESET_FACES.midnight[mode] as RoleValues, from: "midnight" };
}

export const hasLightFace = (id: PresetId) => !!PRESET_FACES[id].light;

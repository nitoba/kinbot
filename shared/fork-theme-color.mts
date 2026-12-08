// fork: colour maths for themes (issue #118). One parser for the few colour spellings a theme may use, oklch <-> sRGB,
// WCAG 2.x contrast and the "make it readable" nudge. Shared by the web app and the gateway, so a file is judged the same
// way in both places. Pure functions, no DOM: `CSS.supports` is the web's extra check, passed in where it is wanted.

export type Rgb = { r: number; g: number; b: number; a: number };
export type Oklch = { l: number; c: number; h: number };

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const NUMBER = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?";
const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** A colour a theme file may hold: a hex, or rgb/hsl/oklch/oklab written with plain numbers. No var(), url(), calc() or names. */
export const COLOR_SHAPE = new RegExp(
  `^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|oklch|oklab)\\([0-9a-z.,%+ /-]{1,80}\\))$`,
  "i",
);

const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linearToSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** oklab -> linear sRGB (Ottosson's matrices). Out-of-gamut channels are clamped. */
function oklabToRgb(l: number, a: number, b: number, alpha: number): Rgb {
  const cl = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const cm = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const cs = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * cl - 3.3077115913 * cm + 0.2309699292 * cs,
    -1.2684380046 * cl + 2.6097574011 * cm - 0.3413193965 * cs,
    -0.0041960863 * cl - 0.7034186147 * cm + 1.707614701 * cs,
  ].map((v) => clamp(linearToSrgb(clamp(v, 0, 1)), 0, 1) * 255);
  return { r: lin[0], g: lin[1], b: lin[2], a: clamp(alpha, 0, 1) };
}

export function rgbToOklch({ r, g, b }: Rgb): Oklch {
  const [lr, lg, lb] = [r, g, b].map((v) => srgbToLinear(v / 255));
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const c = Math.hypot(A, B);
  return { l: L, c, h: c < 1e-4 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 };
}

export function oklchToRgb({ l, c, h }: Oklch, alpha = 1): Rgb {
  const rad = (h * Math.PI) / 180;
  return oklabToRgb(l, c * Math.cos(rad), c * Math.sin(rad), alpha);
}

function hslToRgb(h: number, s: number, l: number, a: number): Rgb {
  const k = (n: number) => (n + h / 30) % 12;
  const f = (n: number) => l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return { r: f(0) * 255, g: f(8) * 255, b: f(4) * 255, a };
}

const num = (token: string, percentOf = 1): number | null => {
  const t = token.trim();
  if (!new RegExp(`^${NUMBER}%?$`, "i").test(t)) return null;
  return t.endsWith("%") ? (Number.parseFloat(t) / 100) * percentOf : Number.parseFloat(t);
};

function hue(token: string): number | null {
  const t = token.trim().toLowerCase();
  const unit = /(deg|turn|rad|grad)$/.exec(t)?.[1];
  const value = num(unit ? t.slice(0, -unit.length) : t);
  if (value === null) return null;
  const degrees =
    unit === "turn" ? value * 360 : unit === "rad" ? (value * 180) / Math.PI : unit === "grad" ? value * 0.9 : value;
  return ((degrees % 360) + 360) % 360;
}

/** Parses the colour spellings `COLOR_SHAPE` allows; anything else (names, var(), calc(), lab(), color-mix()) is null. */
export function parseColor(input: string): Rgb | null {
  const value = input.trim();
  if (!value || value.length > 100) return null;
  if (value.startsWith("#")) {
    if (!HEX.test(value)) return null;
    let hex = value.slice(1);
    if (hex.length <= 4) hex = [...hex].map((c) => c + c).join("");
    const n = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: hex.length === 8 ? n(6) / 255 : 1 };
  }
  const match = /^(rgba?|hsla?|oklch|oklab)\(([^()]*)\)$/i.exec(value);
  if (!match) return null;
  const fn = match[1].toLowerCase();
  const slash = match[2].split("/");
  if (slash.length > 2) return null;
  const parts = slash[0].replaceAll(",", " ").split(/\s+/).filter(Boolean);
  // Legacy syntax carries alpha as a fourth, comma-separated value.
  let alphaToken: string | undefined = slash[1]?.trim();
  if (!alphaToken && parts.length === 4) alphaToken = parts.pop();
  if (parts.length !== 3) return null;
  const alpha = alphaToken === undefined ? 1 : num(alphaToken, 1);
  if (alpha === null) return null;
  const a = clamp(alpha, 0, 1);
  if (fn === "rgb" || fn === "rgba") {
    const channels = parts.map((p) => num(p, 255));
    if (channels.some((c) => c === null)) return null;
    const [r, g, b] = channels as number[];
    return { r: clamp(r, 0, 255), g: clamp(g, 0, 255), b: clamp(b, 0, 255), a };
  }
  if (fn === "hsl" || fn === "hsla") {
    const h = hue(parts[0]);
    const s = num(parts[1], 1);
    const l = num(parts[2], 1);
    if (h === null || s === null || l === null || !parts[1].endsWith("%") || !parts[2].endsWith("%")) return null;
    return hslToRgb(h, clamp(s, 0, 1), clamp(l, 0, 1), a);
  }
  if (fn === "oklch") {
    const l = num(parts[0], 1);
    const c = num(parts[1], 0.4);
    const h = hue(parts[2]);
    if (l === null || c === null || h === null) return null;
    return oklchToRgb({ l: clamp(l, 0, 1), c: Math.max(0, c), h }, a);
  }
  const l = num(parts[0], 1);
  const aa = num(parts[1], 0.4);
  const bb = num(parts[2], 0.4);
  if (l === null || aa === null || bb === null) return null;
  return oklabToRgb(clamp(l, 0, 1), aa, bb, a);
}

/** Whether a theme file may carry this colour: the shape, a spelling this parser reads, and (web only) the browser agrees. */
export function isSafeColor(value: unknown, supports?: (value: string) => boolean): value is string {
  if (typeof value !== "string" || value.length > 64 || !COLOR_SHAPE.test(value)) return false;
  if (parseColor(value) === null) return false;
  return supports ? supports(value) : true;
}

const hex2 = (n: number) =>
  Math.round(clamp(n, 0, 255))
    .toString(16)
    .padStart(2, "0");

export function toHex({ r, g, b, a }: Rgb): string {
  return `#${hex2(r)}${hex2(g)}${hex2(b)}${a < 0.999 ? hex2(a * 255) : ""}`;
}

/** `oklch(0.228 0.02 307)`, the form T3 Code's own themes use. */
const fixed = (n: number, digits: number) => String(Number(n.toFixed(digits)));
export function toOklchString(rgb: Rgb): string {
  const { l, c, h } = rgbToOklch(rgb);
  return `oklch(${fixed(l, 3)} ${fixed(c, 3)} ${fixed(h, 1)}${rgb.a < 0.999 ? ` / ${fixed(rgb.a, 2)}` : ""})`;
}

const channel = (n: number) => String(Math.round(clamp(n, 0, 255)));
export function toRgbString({ r, g, b, a }: Rgb): string {
  return a < 0.999
    ? `rgb(${channel(r)} ${channel(g)} ${channel(b)} / ${Number(a.toFixed(2))})`
    : `rgb(${channel(r)}, ${channel(g)}, ${channel(b)})`;
}

/** The colour over a background, as an opaque colour. */
export function composite(fg: Rgb, bg: Rgb): Rgb {
  if (fg.a >= 0.999) return { ...fg, a: 1 };
  const base = bg.a >= 0.999 ? bg : composite(bg, { r: 255, g: 255, b: 255, a: 1 });
  const over = (f: number, b: number) => f * fg.a + b * (1 - fg.a);
  return { r: over(fg.r, base.r), g: over(fg.g, base.g), b: over(fg.b, base.b), a: 1 };
}

/** `amount` of `b` over `a` (0 = a, 1 = b), in sRGB like CSS color-mix(in srgb). Alpha mixes too. */
export function mix(a: Rgb, b: Rgb, amount: number): Rgb {
  const t = clamp(amount, 0, 1);
  return { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t, a: a.a + (b.a - a.a) * t };
}

/** WCAG relative luminance of an opaque colour. */
export function luminance({ r, g, b }: Rgb): number {
  return 0.2126 * srgbToLinear(r / 255) + 0.7152 * srgbToLinear(g / 255) + 0.0722 * srgbToLinear(b / 255);
}

/** WCAG contrast ratio of `fg` over `bg`; a translucent colour is judged as it looks over what is behind it. */
export function contrastRatio(fg: Rgb, bg: Rgb): number {
  const back = composite(bg, { r: 255, g: 255, b: 255, a: 1 });
  const top = composite(fg, back);
  const [a, b] = [luminance(top), luminance(back)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Contrast of two colour strings, or null when either does not parse. */
export function contrastOf(fg: string, bg: string): number | null {
  const a = parseColor(fg);
  const b = parseColor(bg);
  return a && b ? contrastRatio(a, b) : null;
}

const BLACK: Rgb = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: Rgb = { r: 255, g: 255, b: 255, a: 1 };

/** Black or white, whichever reads better on `bg`. */
export function readableOn(bg: Rgb): Rgb {
  const back = composite(bg, WHITE);
  return contrastRatio(WHITE, back) >= contrastRatio(BLACK, back) ? WHITE : BLACK;
}

/**
 * The nearest colour to `fg` that reads at `min` against every background: it is walked toward black or white (the way that
 * gets there with the least change) in 20 steps, the way T3 Code's chart colours are. Null when nothing gets there.
 */
export function nearestReadable(fg: Rgb, backgrounds: readonly Rgb[], min: number): Rgb | null {
  const passes = (c: Rgb) => backgrounds.every((bg) => contrastRatio(c, bg) >= min);
  const opaque = { ...fg, a: 1 };
  if (passes(opaque)) return opaque;
  const ends = [BLACK, WHITE].filter((end) => passes(end));
  if (!ends.length) return null;
  const walk = (end: Rgb) => {
    for (let step = 1; step <= 20; step += 1) {
      const candidate = mix(opaque, end, step / 20);
      if (passes(candidate)) return candidate;
    }
    return end;
  };
  // Prefer the end the colour already leans to; the other only when that one cannot get there.
  const lean = luminance(opaque) > 0.179 ? WHITE : BLACK;
  const order = ends.includes(lean) ? [lean, ...ends.filter((e) => e !== lean)] : ends;
  const results = order.map(walk);
  const sorted = results.toSorted(
    (x, y) => Math.abs(luminance(x) - luminance(opaque)) - Math.abs(luminance(y) - luminance(opaque)),
  );
  return sorted[0];
}

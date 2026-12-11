// What the stylesheets' depth comes to in a theme, as real colours: the tokens of foundations.css and finish.css are read as
// text and worked out (color-mix, var) over a preset's colours, so a test can hold every theme to the same steps.
import { readFileSync } from "node:fs";
import { mix, oklchToRgb, parseColor, rgbToOklch, composite, type Rgb } from "../../shared/theme-color.mts";
import { ROLES, type RoleValues } from "../../shared/theme-roles.mts";

const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const sheets = [read("foundations.css"), read("finish.css")].map((css) => css.replaceAll(/\/\*[\s\S]*?\*\//g, ""));

/** The `--name: value` pairs of the blocks whose selector is exactly `selector`. */
function tokens(selector: string) {
  const out: Record<string, string> = {};
  for (const css of sheets)
    for (const match of css.matchAll(new RegExp(`(?:^|\\n)${selector.replaceAll(".", "\\.")} \\{([^}]*)\\}`, "g")))
      for (const pair of match[1].matchAll(/(--[\w-]+):\s*([^;]+);/g))
        out[pair[1]] = pair[2].replaceAll(/\s+/g, " ").trim();
  return out;
}
const LIGHT = tokens(":root");
const DARK = tokens(".dark");

/** Splits on the commas that are not inside brackets. */
function args(text: string) {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < text.length; at++) {
    if (text[at] === "(") depth++;
    else if (text[at] === ")") depth--;
    else if (text[at] === "," && !depth) {
      out.push(text.slice(from, at).trim());
      from = at + 1;
    }
  }
  return [...out, text.slice(from).trim()];
}

const lab = (c: Rgb) => {
  const { l, c: chroma, h } = rgbToOklch(c);
  const rad = (h * Math.PI) / 180;
  return [l, chroma * Math.cos(rad), chroma * Math.sin(rad)] as const;
};
/** `amount` of `b` over `a`, in oklab. */
function mixLab(a: Rgb, b: Rgb, amount: number): Rgb {
  const [x, y] = [lab(a), lab(b)];
  const [l, p, q] = x.map((value, index) => value + (y[index] - value) * amount);
  return oklchToRgb({ l, c: Math.hypot(p, q), h: ((Math.atan2(q, p) * 180) / Math.PI + 360) % 360 });
}

/** The colours of a face: the roles it sets (as the app puts them on the page) over the stylesheets' own. */
export function depthOf(roles: RoleValues, dark: boolean, own: readonly string[] = []) {
  const vars: Record<string, string> = { ...LIGHT, ...(dark ? DARK : {}) };
  // A preset writes a role's first variable; the rest are the stylesheet's, worked out from it. A theme of the owner's (`own`
  // roles) writes all of them.
  for (const role of ROLES)
    for (const name of own.includes(role.id) ? role.vars : role.vars.slice(0, 1)) vars[name] = roles[role.id];
  vars["--fg"] = roles.text;
  const color = (text: string): Rgb => {
    const value = text.trim();
    const variable = /^var\((--[\w-]+)\)$/.exec(value);
    if (variable) return color(vars[variable[1]] ?? "#ff00ff");
    if (value === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
    if (value.startsWith("color-mix(")) {
      const [space, first, second] = args(value.slice("color-mix(".length, -1));
      const part = (piece: string) => {
        const share = /\s+([\d.]+)%$/.exec(piece);
        return {
          color: color(share ? piece.slice(0, share.index) : piece),
          share: share ? Number(share[1]) / 100 : null,
        };
      };
      const [a, b] = [part(first), part(second)];
      const amount = b.share ?? 1 - (a.share ?? 0.5);
      if (a.color.a < 0.999 || b.color.a < 0.999) {
        // Premultiplied, as the browser mixes a translucent colour.
        const alpha = a.color.a * (1 - amount) + b.color.a * amount;
        const at = (x: number, y: number) =>
          alpha ? (x * a.color.a * (1 - amount) + y * b.color.a * amount) / alpha : 0;
        return { r: at(a.color.r, b.color.r), g: at(a.color.g, b.color.g), b: at(a.color.b, b.color.b), a: alpha };
      }
      return space.includes("oklab") ? mixLab(a.color, b.color, amount) : mix(a.color, b.color, amount);
    }
    const parsed = parseColor(value);
    if (!parsed) throw new Error(`Can't work out ${value}`);
    return parsed;
  };
  const ground = color("var(--bg-chat)");
  const card = composite(color("var(--surface-raised)"), ground);
  const over = (name: string) => composite(color(`var(${name})`), card);
  return {
    ground,
    card,
    control: over("--surface-control"),
    tile: over("--surface-tile"),
    inset: over("--surface-inset"),
    fill2: over("--fill-2"),
    edge: over("--edge"),
    text: over("--fg"),
    detail: over("--fg-muted"),
    color,
  };
}

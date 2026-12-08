// fork: the strict sanitizer for the custom CSS in a T3 Code theme (issue #118). A theme file is untrusted input, so its
// `css` is never injected as written: it is read into rules, each selector and declaration is checked against an allow-list,
// and what is left is written out again by `cssToText`, scoped to the app root. Nothing that loads (a url(), an @import, an
// image-set(), a remote font) survives, and nothing that moves or covers the page (position, display, z-index).
// Pure functions, no DOM, so the same code runs in the browser and in tests.

export type CssRule = { selector: string; declarations: [property: string, value: string][] };
export type RemovedKind =
  "import" | "font" | "image" | "at-rule" | "selector" | "property" | "value" | "nested" | "too-long";
export type CssRemoved = { kind: RemovedKind; detail: string };
export type CssResult = { rules: CssRule[]; removed: CssRemoved[] };

export const MAX_CSS_INPUT = 100_000;
export const MAX_CSS_OUTPUT = 32_000;
const MAX_RULES = 400;
const MAX_DECLARATIONS = 80;

/** The attribute the app root carries while a theme's CSS is on; every rule is scoped under it. */
export const CSS_SCOPE = "html[data-kin-css]";

const PROPERTIES = new Set(
  (
    "color background background-color background-image background-size background-position background-repeat background-clip " +
    "border border-color border-width border-style border-radius outline outline-color outline-width outline-style outline-offset " +
    "box-shadow text-shadow opacity font-weight font-style font-size letter-spacing line-height text-decoration " +
    "text-decoration-color text-decoration-line text-decoration-style text-decoration-thickness text-underline-offset " +
    "text-transform accent-color caret-color fill stroke backdrop-filter filter transition transition-property " +
    "transition-duration transition-timing-function transition-delay padding margin gap row-gap column-gap scrollbar-color"
  ).split(" "),
);
const PROPERTY_FAMILIES =
  /^(?:border|padding|margin)-(?:top|right|bottom|left|inline|block|start|end|top-left|top-right|bottom-left|bottom-right|start-start|start-end|end-start|end-end)(?:-(?:color|width|style|left|right|radius|start|end))?$/;

const FUNCTIONS = new Set(
  (
    "rgb rgba hsl hsla oklch oklab color-mix calc min max clamp var linear-gradient radial-gradient conic-gradient " +
    "repeating-linear-gradient repeating-radial-gradient cubic-bezier steps blur brightness contrast saturate drop-shadow hue-rotate grayscale sepia invert"
  ).split(" "),
);

// What loads or runs. Matched on the lower-cased value, with spaces gone, so a split-up word does not slip by.
const LOADS =
  /(?:url|image-set|-webkit-image-set|image|src|element|expression|attr|env|paint|cross-fade|local|format)\(|https?:|data:|javascript:|vbscript:|\/\/|-moz-binding|behavior:|@/;
const NEVER_IN_VALUE = /[\\{};<>]/;

const SELECTOR_CHARS = /^[A-Za-z0-9_\-.#*[\]="' :()>+~^$|,%/]+$/;

/** Scans from `start` to the matching close of `{`, skipping strings and nested blocks; returns the index of the `}`. */
function blockEnd(text: string, start: number): number {
  let depth = 0;
  let quote = "";
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = "";
      else if (ch === "\n") quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{") depth += 1;
    else if (ch === "}" && --depth === 0) return i;
  }
  return text.length;
}

/** Splits at `separator` where it is not inside a string, parentheses, brackets or braces. */
function splitTop(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote || ch === "\n") quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === separator && depth === 0) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(text.slice(from));
  return parts;
}

function stripComments(text: string): string {
  let out = "";
  let quote = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === quote || ch === "\n") quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) break;
      out += " ";
      i = end + 1;
    } else out += ch;
  }
  return out;
}

const short = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 60);

function validSelector(selector: string): boolean {
  const s = selector.trim();
  if (!s || s.length > 200 || !SELECTOR_CHARS.test(s)) return false;
  if (/url\(|expression|javascript:|\/\*|\*\//i.test(s)) return false;
  const quotes = (s.match(/["']/g) ?? []).length;
  return quotes % 2 === 0 && /^[A-Za-z.#*[:]/.test(s);
}

function propertyAllowed(property: string): boolean {
  if (/^--[a-z0-9-]{1,60}$/.test(property)) return true;
  if (property.startsWith("-")) return false;
  return PROPERTIES.has(property) || PROPERTY_FAMILIES.test(property);
}

/** The reason a value is refused, or null. A value is words, numbers, colours and the functions on the allow-list. */
function valueProblem(value: string): RemovedKind | null {
  if (!value || value.length > 300) return "too-long";
  if (NEVER_IN_VALUE.test(value)) return "value";
  const squashed = value.toLowerCase().replace(/\s+/g, "");
  if (/(?:url|image-set|-webkit-image-set|src)\(/.test(squashed)) return "image";
  if (LOADS.test(squashed)) return "value";
  for (const match of value.matchAll(/([a-z-]+)\s*\(/gi)) if (!FUNCTIONS.has(match[1].toLowerCase())) return "value";
  const quotes = (value.match(/["']/g) ?? []).length;
  if (quotes) return "value";
  return null;
}

/** Reads CSS text into the rules that pass. `removed` says what was dropped and why, for the import summary. */
export function sanitizeCss(input: string): CssResult {
  const removed: CssRemoved[] = [];
  const rules: CssRule[] = [];
  if (input.length > MAX_CSS_INPUT) return { rules, removed: [{ kind: "too-long", detail: "The CSS is too long" }] };
  const text = stripComments(input);
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i += 1;
    if (i >= text.length) break;
    // A stray `}` or `;` between rules is skipped, so one bad rule cannot take the rest with it.
    if (text[i] === "}" || text[i] === ";") {
      i += 1;
      continue;
    }
    if (text[i] === "@") {
      const name = /^@[a-z-]+/i.exec(text.slice(i))?.[0].toLowerCase() ?? "@";
      const semi = splitTop(text.slice(i), ";")[0];
      const brace = text.indexOf("{", i);
      // An at-rule ends at its `;`, or at the close of its block when the `{` comes first.
      const end = brace !== -1 && brace < i + semi.length ? blockEnd(text, brace) + 1 : i + semi.length + 1;
      const body = text.slice(i, end);
      const remote = /url\(|https?:|\/\//i.test(body);
      if (name === "@import")
        removed.push({ kind: "import", detail: remote ? "an @import of a remote file" : "an @import" });
      else if (name === "@font-face") removed.push({ kind: "font", detail: remote ? "a remote font" : "a font file" });
      else removed.push({ kind: "at-rule", detail: `an ${name} rule` });
      i = end;
      continue;
    }
    const open = text.indexOf("{", i);
    if (open === -1) {
      removed.push({ kind: "selector", detail: short(text.slice(i)) });
      break;
    }
    const prelude = text.slice(i, open);
    const close = blockEnd(text, open);
    const body = text.slice(open + 1, close);
    i = close + 1;
    if (prelude.includes(";") || prelude.includes("}")) {
      removed.push({ kind: "selector", detail: short(prelude) });
      continue;
    }
    const selectors = splitTop(prelude, ",").map((s) => s.trim());
    const good = selectors.filter((s) => validSelector(s));
    for (const s of selectors) if (!good.includes(s)) removed.push({ kind: "selector", detail: short(s) });
    const declarations: [string, string][] = [];
    for (const chunk of splitTop(body, ";")) {
      const piece = chunk.trim();
      if (!piece) continue;
      if (piece.includes("{") || piece.includes("}")) {
        removed.push({ kind: "nested", detail: short(piece) });
        continue;
      }
      const colon = piece.indexOf(":");
      if (colon === -1) {
        removed.push({ kind: "property", detail: short(piece) });
        continue;
      }
      const property = piece.slice(0, colon).trim().toLowerCase();
      const value = piece
        .slice(colon + 1)
        .replace(/\s*!important\s*$/i, "")
        .trim();
      if (!propertyAllowed(property)) {
        removed.push({ kind: "property", detail: property });
        continue;
      }
      const problem = valueProblem(value);
      if (problem) {
        removed.push({ kind: problem, detail: problem === "image" ? "an image" : `${property}: ${short(value)}` });
        continue;
      }
      if (declarations.length < MAX_DECLARATIONS) declarations.push([property, value]);
    }
    if (!good.length || !declarations.length) continue;
    if (rules.length >= MAX_RULES) {
      removed.push({ kind: "too-long", detail: "More rules than a theme may carry" });
      break;
    }
    rules.push({ selector: good.join(", "), declarations });
  }
  const output = cssToText(rules);
  if (output.length > MAX_CSS_OUTPUT) {
    removed.push({ kind: "too-long", detail: "The CSS is too long" });
    return { rules: [], removed };
  }
  return { rules, removed };
}

/** Puts a selector under the app root; a selector that names the root (html, :root, body) becomes the root. */
function scoped(selector: string, scope: string): string {
  return splitTop(selector, ",")
    .map((s) => s.trim())
    .map((s) => {
      const root = /^(?:html|:root|body)(?![\w-])/i.exec(s);
      return root ? scope + s.slice(root[0].length) : `${scope} ${s}`;
    })
    .join(", ");
}

/** The rules as CSS text, from parts that were checked one by one; never the input. */
export function cssToText(rules: readonly CssRule[], scope = ""): string {
  return rules
    .map((rule) => {
      const selector = scope ? scoped(rule.selector, scope) : rule.selector;
      return `${selector} { ${rule.declarations.map(([p, v]) => `${p}: ${v};`).join(" ")} }`;
    })
    .join("\n");
}

/** The removed parts in plain words, grouped: "a remote font, an image, 2 other rules". */
export function describeRemoved(removed: readonly CssRemoved[]): string[] {
  const out: string[] = [];
  const count = (kind: RemovedKind) => removed.filter((r) => r.kind === kind).length;
  if (removed.some((r) => r.kind === "import")) out.push("an @import");
  if (removed.some((r) => r.kind === "font")) out.push("a remote font");
  if (removed.some((r) => r.kind === "image")) out.push("an image");
  const atRules = count("at-rule");
  if (atRules) out.push(atRules === 1 ? "an at-rule" : `${atRules} at-rules`);
  const props = count("property") + count("value") + count("nested");
  if (props) out.push(props === 1 ? "1 setting" : `${props} settings`);
  const selectors = count("selector");
  if (selectors) out.push(selectors === 1 ? "a selector" : `${selectors} selectors`);
  if (removed.some((r) => r.kind === "too-long")) out.push("the part that was too long");
  return out;
}

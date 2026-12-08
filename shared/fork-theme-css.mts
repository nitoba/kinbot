// fork: the strict sanitizer for the custom CSS in a T3 Code theme (issue #118). A theme file is untrusted input, and a bot can
// plant one, so a theme's CSS may only change colours. It is read into rules, each selector and declaration is checked against
// an allow-list of colour-only properties, and what is left is written out again by `cssToText` inside
// `@scope (html[data-kin-css]) to ([data-kin-trusted])`: nothing in the sheet reaches a part of the app marked as trusted
// (the approval card, the Vault prompt, the rules, Settings › Appearance). Never injected as written, never layout, size,
// opacity, position, motion, `url()`, at-rules or remote fonts. Custom properties are not kept as CSS: those on the root
// that name a colour role come back in `variables`, for the caller to turn into role overrides the contrast check can see.
// Pure functions, no DOM, one forward pass over the text (no slicing of the rest of the input), so a hostile file is cheap.

export type CssRule = { selector: string; declarations: [property: string, value: string][] };
export type RemovedKind =
  "import" | "font" | "image" | "at-rule" | "selector" | "property" | "value" | "nested" | "too-long";
export type CssRemoved = { kind: RemovedKind; detail: string };
export type CssResult = {
  rules: CssRule[];
  /** `--name: value` pairs from rules on `:root`, `html` or `body`, for the caller to keep or drop; never written as CSS. */
  variables: Record<string, string>;
  removed: CssRemoved[];
};

export const MAX_CSS_INPUT = 100_000;
export const MAX_CSS_OUTPUT = 32_000;
const MAX_RULES = 400;
const MAX_DECLARATIONS = 80;
const MAX_VARIABLES = 80;

/** The attribute the app root carries while a theme's CSS is on; the sheet is scoped under it. */
export const CSS_SCOPE = "html[data-kin-css]";
/** What marks a part of the app a theme's CSS never reaches: the approval card, the Vault prompt, rules, Appearance. */
export const TRUSTED_ATTR = "data-kin-trusted";
const SCOPE_OPEN = `@scope (${CSS_SCOPE}) to ([${TRUSTED_ATTR}])`;

// Colour only. A theme restyles what things look like, never where they are, how big, how visible or whether they take clicks.
const PROPERTIES = new Set(
  (
    "color background-color background-image border-color outline-color text-decoration-color fill stroke accent-color " +
    "caret-color scrollbar-color box-shadow"
  ).split(" "),
);
const BORDER_COLOR =
  /^border-(?:top|right|bottom|left|inline|inline-start|inline-end|block|block-start|block-end)-color$/;

const FUNCTIONS = new Set(
  (
    "rgb rgba hsl hsla oklch oklab color-mix calc min max clamp var linear-gradient radial-gradient conic-gradient " +
    "repeating-linear-gradient repeating-radial-gradient"
  ).split(" "),
);

// What loads or runs. Matched on the lower-cased value with spaces gone, so a split-up word does not slip by.
const LOADS =
  /(?:url|image-set|-webkit-image-set|image|src|element|expression|attr|env|paint|cross-fade|local|format)\(|https?:|data:|javascript:|vbscript:|\/\/|-moz-binding|behavior:|@/;
const NEVER_IN_VALUE = /[\\{};<>]/;
const SELECTOR_CHARS = /^[A-Za-z0-9_\-.#*[\]="' :()>+~^$|,%/]+$/;
const ROOT_SELECTOR = /^(?:html|:root|body)$/i;
const VARIABLE = /^--[a-z0-9-]{1,60}$/;

/** Index of the `}` that closes the `{` at `start`, skipping strings and nested blocks; the text's end when it never closes. */
function blockEnd(text: string, start: number): number {
  let depth = 0;
  let quote = "";
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote || ch === "\n") quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{") depth += 1;
    else if (ch === "}" && --depth === 0) return i;
  }
  return text.length;
}

/** Where the statement that starts at `from` ends: past its top-level `;`, or past the close of its `{ }` block. */
function statementEnd(text: string, from: number): number {
  let paren = 0;
  let quote = "";
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote || ch === "\n") quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") paren += 1;
    else if (ch === ")" || ch === "]") paren = Math.max(0, paren - 1);
    else if (ch === ";" && paren === 0) return i + 1;
    else if (ch === "{") return blockEnd(text, i) + 1;
  }
  return text.length;
}

/** Splits `text` (a bounded piece: a selector list or a rule body) at `separator`, outside strings and brackets. */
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
  const out: string[] = [];
  let quote = "";
  let from = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote || ch === "\n") quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "/" && text[i + 1] === "*") {
      out.push(text.slice(from, i), " ");
      const end = text.indexOf("*/", i + 2);
      if (end === -1) return out.join("");
      from = end + 2;
      i = end + 1;
    }
  }
  out.push(text.slice(from));
  return out.join("");
}

const short = (text: string) => text.slice(0, 200).replace(/\s+/g, " ").trim().slice(0, 60);

/** Whether every `(` and `[` is closed in order, outside strings. */
function balanced(value: string): boolean {
  const stack: string[] = [];
  let quote = "";
  for (const ch of value) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") stack.push(ch);
    else if (ch === ")" || ch === "]") {
      if (stack.pop() !== (ch === ")" ? "(" : "[")) return false;
    }
  }
  return !quote && stack.length === 0;
}

function validSelector(selector: string): boolean {
  const s = selector.trim();
  if (!s || s.length > 200 || !SELECTOR_CHARS.test(s) || !balanced(s)) return false;
  if (/url\(|expression|javascript:|\/\*|\*\//i.test(s)) return false;
  return /^[A-Za-z.#*[:]/.test(s);
}

function propertyAllowed(property: string): boolean {
  return PROPERTIES.has(property) || BORDER_COLOR.test(property);
}

/** The reason a value is refused, or null. A value is a colour or a gradient of colours, in the functions on the allow-list. */
function valueProblem(value: string): RemovedKind | null {
  if (!value || value.length > 300) return "too-long";
  if (NEVER_IN_VALUE.test(value) || !balanced(value)) return "value";
  const squashed = value.toLowerCase().replace(/\s+/g, "");
  if (/(?:url|image-set|-webkit-image-set|src)\(/.test(squashed)) return "image";
  if (LOADS.test(squashed)) return "value";
  for (const match of value.matchAll(/([a-z-]+)\(/gi)) if (!FUNCTIONS.has(match[1].toLowerCase())) return "value";
  if (/["']/.test(value)) return "value";
  return null;
}

/** The value of a declaration without a trailing `!important` (never kept: it only wins fights). */
function plainValue(raw: string): string {
  const value = raw.trim();
  return /!important$/i.test(value) ? value.slice(0, -"!important".length).trimEnd() : value;
}

/** Reads CSS text into the rules that pass. `removed` says what was dropped and why, for the import summary. */
export function sanitizeCss(input: string): CssResult {
  const removed: CssRemoved[] = [];
  const rules: CssRule[] = [];
  const variables: Record<string, string> = {};
  if (input.length > MAX_CSS_INPUT)
    return { rules, variables, removed: [{ kind: "too-long", detail: "The CSS is too long" }] };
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
      const end = statementEnd(text, i);
      const name = /^@[a-z-]*/i.exec(text.slice(i, i + 40))?.[0].toLowerCase() ?? "@";
      const head = text.slice(i, Math.min(end, i + 600));
      const remote = /url\(|https?:|\/\//i.test(head);
      if (name === "@import")
        removed.push({ kind: "import", detail: remote ? "an @import of a remote file" : "an @import" });
      else if (name === "@font-face") removed.push({ kind: "font", detail: remote ? "a remote font" : "a font file" });
      else removed.push({ kind: "at-rule", detail: `an ${name} rule` });
      i = end;
      continue;
    }
    const open = text.indexOf("{", i);
    if (open === -1) {
      removed.push({ kind: "selector", detail: short(text.slice(i, i + 200)) });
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
    const good: string[] = [];
    for (const s of selectors) {
      if (validSelector(s)) good.push(s);
      else if (removed.length < 200) removed.push({ kind: "selector", detail: short(s) });
    }
    // Custom properties count only on the root itself; every selector of the rule must be the root.
    const onRoot = good.length > 0 && good.length === selectors.length && good.every((s) => ROOT_SELECTOR.test(s));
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
      const value = plainValue(piece.slice(colon + 1));
      const variable = VARIABLE.test(property);
      if (!variable && !propertyAllowed(property)) {
        removed.push({ kind: "property", detail: short(property) });
        continue;
      }
      if (variable && !onRoot) {
        removed.push({ kind: "property", detail: short(property) });
        continue;
      }
      const problem = valueProblem(value);
      if (problem) {
        removed.push({
          kind: problem,
          detail: problem === "image" ? "an image" : `${short(property)}: ${short(value)}`,
        });
        continue;
      }
      if (variable) {
        if (Object.keys(variables).length < MAX_VARIABLES) variables[property] = value;
      } else if (declarations.length < MAX_DECLARATIONS) declarations.push([property, value]);
    }
    if (!good.length || !declarations.length) continue;
    if (rules.length >= MAX_RULES) {
      removed.push({ kind: "too-long", detail: "More rules than a theme may carry" });
      break;
    }
    rules.push({ selector: good.join(", "), declarations });
  }
  if (cssToText(rules).length > MAX_CSS_OUTPUT) {
    removed.push({ kind: "too-long", detail: "The CSS is too long" });
    return { rules: [], variables, removed };
  }
  return { rules, variables, removed };
}

/** A selector relative to the scope root: a rule that names the root (html, :root) becomes `:scope`. */
function relative(selector: string): string {
  return splitTop(selector, ",")
    .map((s) => s.trim())
    .map((s) => {
      const root = /^(?:html|:root)(?![\w-])/i.exec(s);
      return root ? `:scope${s.slice(root[0].length)}` : s;
    })
    .join(", ");
}

/**
 * The rules as CSS text, from parts that were checked one by one; never the input. With `scoped`, inside
 * `@scope (html[data-kin-css]) to ([data-kin-trusted])`, so it never reaches the trusted parts of the app.
 */
export function cssToText(rules: readonly CssRule[], scoped = false): string {
  const body = rules
    .map(
      (rule) =>
        `${scoped ? relative(rule.selector) : rule.selector} { ${rule.declarations.map(([p, v]) => `${p}: ${v};`).join(" ")} }`,
    )
    .join("\n");
  return scoped && body ? `${SCOPE_OPEN} {\n${body}\n}` : body;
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

// (#306) An organization's SVG logo, rewritten from an allowlist: the gateway keeps only shapes, gradients, clips, masks
// and text, with attributes it knows, and refers only inside the drawing (`#id`). Everything else (scripts, handlers,
// foreignObject, images, links, animations, filters, namespaced elements, external `href`s and CSS `url()`s, processing
// instructions, a DOCTYPE's internal subset) is dropped or refuses the file. One pass over the text, never a regex that can
// backtrack: a hostile file costs the gateway at most a linear scan of its 2 MB.

/** Elements a logo can draw with. Anything else is dropped with what it holds. */
const ELEMENTS = new Set([
  "svg",
  "g",
  "defs",
  "title",
  "desc",
  "symbol",
  "use",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "linearGradient",
  "radialGradient",
  "stop",
  "clipPath",
  "mask",
  "pattern",
  "marker",
  "style",
]);
/** Elements whose text is kept (the rest only hold elements and whitespace). */
const TEXT_ELEMENTS = new Set(["title", "desc", "text", "tspan", "style"]);

/** Attributes a logo can carry, by their name as written. `href` and `xlink:href` are kept only as `href="#id"`. */
const ATTRIBUTES = new Set([
  "id",
  "class",
  "style",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "fx",
  "fy",
  "fr",
  "dx",
  "dy",
  "width",
  "height",
  "d",
  "points",
  "pathLength",
  "transform",
  "viewBox",
  "preserveAspectRatio",
  "version",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "opacity",
  "color",
  "display",
  "visibility",
  "overflow",
  "clip-path",
  "clip-rule",
  "clipPathUnits",
  "mask",
  "maskUnits",
  "maskContentUnits",
  "gradientUnits",
  "gradientTransform",
  "spreadMethod",
  "offset",
  "stop-color",
  "stop-opacity",
  "patternUnits",
  "patternContentUnits",
  "patternTransform",
  "markerWidth",
  "markerHeight",
  "markerUnits",
  "refX",
  "refY",
  "orient",
  "marker-start",
  "marker-mid",
  "marker-end",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "text-anchor",
  "dominant-baseline",
  "letter-spacing",
  "word-spacing",
  "paint-order",
  "vector-effect",
  "shape-rendering",
  "text-rendering",
  "mix-blend-mode",
  "isolation",
  "xml:space",
]);
const HREFS = new Set(["href", "xlink:href"]);
const PREDEFINED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** At most this many elements and this deep: a logo, not a document. */
export const MAX_SVG_ELEMENTS = 20_000;
export const MAX_SVG_DEPTH = 64;

class Refused extends Error {}
const refuse = (): never => {
  throw new Refused();
};

/** Reads `&name;` and `&#…;` references; a named one beyond XML's five needs a DTD, so the file is refused. */
function decode(text: string): string {
  if (!text.includes("&")) return text;
  let out = "";
  let at = 0;
  for (;;) {
    const amp = text.indexOf("&", at);
    if (amp < 0) return out + text.slice(at);
    out += text.slice(at, amp);
    const semi = text.indexOf(";", amp);
    if (semi < 0 || semi - amp > 12) refuse();
    const name = text.slice(amp + 1, semi);
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (!Number.isFinite(code) || code < 1 || code > 0x10ffff) refuse();
      out += String.fromCodePoint(code);
    } else if (Object.hasOwn(PREDEFINED, name)) out += PREDEFINED[name];
    else refuse();
    at = semi + 1;
  }
}

const escapeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttribute = (text: string) => escapeText(text).replace(/"/g, "&quot;");

/** CSS a logo may carry: no escapes, no imports, no `url()` but to an id in the drawing, nothing a script can hide in. */
function safeCss(css: string): boolean {
  const squeezed = [...css.toLowerCase().replace(/\s+/g, "")].filter((char) => char.charCodeAt(0) > 0x1f).join("");
  // No escapes (they spell anything), no at-rules (imports, fonts), nothing that loads or runs.
  if (squeezed.includes("\\") || squeezed.includes("@")) return false;
  if (
    /javascript:|vbscript:|data:|expression\(|image-set\(|image\(|cross-fade\(|element\(|-moz-binding|behavior:/.test(
      squeezed,
    )
  )
    return false;
  for (let at = squeezed.indexOf("url("); at >= 0; at = squeezed.indexOf("url(", at + 4)) {
    const target = squeezed.slice(at + 4).replace(/^["']/, "");
    if (!target.startsWith("#")) return false;
  }
  return true;
}

/** An attribute as kept, or null to drop it. */
function keepAttribute(name: string, value: string): [string, string] | null {
  if (HREFS.has(name)) {
    const target = value.trim();
    // Only to something in the drawing, and only where SVG follows one (a gradient's template, a `use`).
    return /^#[\w.:-]+$/.test(target) ? ["href", target] : null;
  }
  if (!ATTRIBUTES.has(name)) return null;
  if (!safeCss(value)) return null;
  return [name, value];
}

/** Skips whitespace, comments and processing instructions (what may follow the drawing); where something else starts. */
function skipMisc(text: string, at: number): number {
  for (let steps = 0; steps < 1000; steps++) {
    while (at < text.length && /\s/.test(text[at])) at++;
    const opener = text.startsWith("<!--", at) ? "-->" : text.startsWith("<?", at) ? "?>" : null;
    if (!opener) return at;
    const end = text.indexOf(opener, at + 2);
    if (end < 0) return at;
    at = end + opener.length;
  }
  return at;
}

/** Skips the prologue: a BOM, whitespace, the XML declaration, comments and a DOCTYPE without an internal subset. */
function skipPrologue(text: string): number {
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (let steps = 0; steps < 1000; steps++) {
    while (at < text.length && /\s/.test(text[at])) at++;
    if (text.startsWith("<?xml", at)) {
      const end = text.indexOf("?>", at);
      if (end < 0 || steps > 0) refuse();
      at = end + 2;
    } else if (text.startsWith("<!--", at)) {
      const end = text.indexOf("-->", at + 4);
      if (end < 0) refuse();
      at = end + 3;
    } else if (text.startsWith("<!DOCTYPE", at)) {
      const end = text.indexOf(">", at);
      if (end < 0 || text.slice(at, end).includes("[")) refuse();
      at = end + 1;
    } else return at;
  }
  return refuse();
}

const NAME = /^[A-Za-z_][\w.:-]*$/;

/** The tag starting at `<` at `at`: its name, attributes, whether it closes itself, and where it ends. */
function readTag(text: string, at: number) {
  let i = at + 1;
  const closing = text[i] === "/";
  if (closing) i++;
  const nameStart = i;
  while (i < text.length && !/[\s/>]/.test(text[i])) i++;
  const name = text.slice(nameStart, i);
  if (!NAME.test(name)) refuse();
  const attributes: [string, string][] = [];
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (i >= text.length) refuse();
    if (text[i] === ">") return { name, closing, empty: false, attributes, end: i + 1 };
    if (text[i] === "/" && text[i + 1] === ">" && !closing)
      return { name, closing, empty: true, attributes, end: i + 2 };
    if (closing) refuse();
    const attributeStart = i;
    while (i < text.length && !/[\s=/>]/.test(text[i])) i++;
    const attribute = text.slice(attributeStart, i);
    if (!NAME.test(attribute)) refuse();
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text[i] !== "=") refuse();
    i++;
    while (i < text.length && /\s/.test(text[i])) i++;
    const quote = text[i];
    if (quote !== '"' && quote !== "'") refuse();
    const close = text.indexOf(quote, i + 1);
    if (close < 0) refuse();
    const raw = text.slice(i + 1, close);
    if (raw.includes("<")) refuse();
    attributes.push([attribute, decode(raw)]);
    i = close + 1;
  }
}

/**
 * The logo rewritten from the allowlist, or null when it isn't an SVG (its first element must be `<svg>`), is malformed,
 * or needs what a logo can't have (a DTD's entities, too many elements).
 */
export function sanitizeSvg(input: string): string | null {
  try {
    return rewrite(input);
  } catch (error) {
    if (error instanceof Refused) return null;
    throw error;
  }
}

function rewrite(text: string): string {
  let at = skipPrologue(text);
  if (!text.startsWith("<svg", at) || !/[\s/>]/.test(text[at + 4] ?? "")) refuse();
  let out = "";
  /** Open elements, and whether each is kept. */
  const open: { name: string; kept: boolean }[] = [];
  let elements = 0;
  const kept = () => open.length > 0 && open[open.length - 1].kept;
  const addText = (raw: string) => {
    const top = open[open.length - 1];
    if (!top?.kept) return;
    const value = decode(raw);
    if (!TEXT_ELEMENTS.has(top.name)) return;
    if (top.name === "style" && !safeCss(value)) return;
    out += escapeText(value);
  };
  while (at < text.length) {
    const lt = text.indexOf("<", at);
    if (lt < 0) {
      if (open.length) refuse();
      if (text.slice(at).trim()) refuse();
      break;
    }
    if (lt > at) {
      if (!open.length) {
        if (text.slice(at, lt).trim()) refuse();
      } else addText(text.slice(at, lt));
    }
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end < 0) refuse();
      at = end + 3;
    } else if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9);
      if (end < 0) refuse();
      const top = open[open.length - 1];
      if (top?.kept && TEXT_ELEMENTS.has(top.name)) {
        const value = text.slice(lt + 9, end);
        if (top.name !== "style" || safeCss(value)) out += escapeText(value);
      }
      at = end + 3;
    } else if (text.startsWith("<?", lt)) {
      // A processing instruction (an xml-stylesheet among them) is dropped.
      const end = text.indexOf("?>", lt + 2);
      if (end < 0) refuse();
      at = end + 2;
    } else if (text.startsWith("<!", lt)) {
      refuse(); // a DOCTYPE or a declaration inside the drawing
    } else {
      const tag = readTag(text, lt);
      at = tag.end;
      if (tag.closing) {
        const top = open.pop();
        if (!top || top.name !== tag.name) refuse();
        if (top!.kept) out += `</${top!.name}>`;
        if (!open.length) {
          if (skipMisc(text, at) < text.length) refuse();
          break;
        }
        continue;
      }
      if (++elements > MAX_SVG_ELEMENTS || open.length >= MAX_SVG_DEPTH) refuse();
      if (!open.length && tag.name !== "svg") refuse();
      const keep = (open.length === 0 || kept()) && ELEMENTS.has(tag.name);
      if (keep) {
        let attributes = "";
        const written = new Set<string>();
        if (!open.length) attributes += ' xmlns="http://www.w3.org/2000/svg"';
        for (const [name, value] of tag.attributes) {
          const attribute = keepAttribute(name, value);
          if (!attribute || written.has(attribute[0])) continue;
          written.add(attribute[0]);
          attributes += ` ${attribute[0]}="${escapeAttribute(attribute[1])}"`;
        }
        out += `<${tag.name}${attributes}${tag.empty ? "/>" : ">"}`;
      }
      if (!tag.empty) open.push({ name: tag.name, kept: keep });
      else if (!open.length) {
        if (skipMisc(text, at) < text.length) refuse();
        break;
      }
    }
  }
  if (open.length) refuse();
  return out;
}

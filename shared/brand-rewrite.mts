// fork: says Kinbot wherever the app shows Threebot's name, without editing Threebot's files, so a weekly
// sync never conflicts on a user-facing line. Only prose changes; internal names stay Threebot's
// (THREEBOT_HOME, `threebot.*` storage keys, `.threebot.json`, URLs of the upstream repo, file names).
// See FORK.md "Branding". The web build runs it as a Vite plugin (web/plugins/fork-brand.ts); the tests run
// the same rules over the web sources, the built bundle and the gateway's sources.
import { CLI_NAME, PRODUCT_NAME } from "./brand.mts";

/** A character that makes "Threebot" part of an identifier, a path, a URL or an address: not prose. */
const BEFORE = String.raw`(?<![\w./@#:$])`;
/** A release asset's file name (`Threebot-Setup-<version>.exe`, `Threebot-<version>-win64.zip`), see release.yml. */
const ASSET = String.raw`-(?:Setup-|\d|<|&lt;|\$)`;
const AFTER = String.raw`(?![\w@/#]|\.[A-Za-z]|${ASSET})`;
/** The capitalized name: "Threebot", "Threebot's", "Threebot." at the end of a sentence. */
const NAME = new RegExp(`${BEFORE}Threebot${AFTER}`, "g");
/** The command people type, shown in text (`threebot update`), or its name leading a message (`threebot: …`). */
const COMMANDS = "up|update|serve|profile|status|service|tailscale|tunnel|bridge|password|version|rollback|help";
const COMMAND = new RegExp(`${BEFORE}threebot(?= (?:${COMMANDS})\\b|: )`, "g");

export type Edit = { start: number; end: number; to: string };

/** Where prose in `text` says Threebot, and what it should say instead. */
export function brandEdits(text: string): Edit[] {
  const edits: Edit[] = [];
  // In source text `\n` and `\t` read as a break; the same length keeps every position.
  const probe = text.replace(/\\[nrt]/g, "  ");
  for (const [re, to] of [
    [NAME, PRODUCT_NAME],
    [COMMAND, CLI_NAME],
  ] as const) {
    for (const match of probe.matchAll(re)) edits.push({ start: match.index, end: match.index + match[0].length, to });
  }
  return edits.toSorted((a, b) => a.start - b.start);
}

function splice(text: string, edits: Edit[]) {
  let out = "";
  let at = 0;
  for (const edit of edits) {
    out += text.slice(at, edit.start) + edit.to;
    at = edit.end;
  }
  return out + text.slice(at);
}

/** Plain text, Markdown or HTML: every place it says Threebot as a name. */
export const brandText = (text: string) => splice(text, brandEdits(text));

type Node = { type: string; start: number; end: number; [key: string]: unknown };
/** `parseAst` from Vite (or rolldown): ESTree with `start`/`end`, JSX and TypeScript by `lang`. */
export type Parse = (code: string, options?: { lang?: "js" | "jsx" | "ts" | "tsx" }) => Node;

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && "type" in value;
const langOf = (file: string) =>
  file.endsWith(".tsx") ? "tsx" : file.endsWith(".jsx") ? "jsx" : /\.[cm]?ts$/.test(file) ? "ts" : "js";

/** Calls whose string argument is looked up or compared, never shown. */
const LOOKUPS = new Set([
  "includes",
  "startsWith",
  "endsWith",
  "indexOf",
  "has",
  "get",
  "set",
  "getItem",
  "setItem",
  "removeItem",
  "querySelector",
  "querySelectorAll",
  "getAttribute",
  "setAttribute",
  "test",
  "matches",
]);
/** JSX attributes that name something instead of saying it. */
const NAMING_ATTRIBUTES = new Set([
  "className",
  "id",
  "htmlFor",
  "key",
  "href",
  "src",
  "accept",
  "name",
  "type",
  "role",
  "to",
]);
const KEYED = new Set([
  "Property",
  "PropertyDefinition",
  "MethodDefinition",
  "TSPropertySignature",
  "TSEnumMember",
  "TSMethodSignature",
]);

/** A string that names something (an import, a key, a header, a value compared against) is not text people read. */
function isSaid(node: Node, parent: Node | undefined, grand: Node | undefined) {
  if (!parent) return true;
  if (/^(Import|Export)/.test(parent.type) || parent.type === "TSLiteralType" || parent.type === "TSImportType")
    return false;
  if (KEYED.has(parent.type) && parent.key === node && !parent.computed) return false;
  if (parent.type === "MemberExpression" && parent.property === node) return false;
  if (parent.type === "BinaryExpression" && /^[!=]==?$/.test(String(parent.operator))) return false;
  if (parent.type === "SwitchCase" && parent.test === node) return false;
  if (parent.type === "TaggedTemplateExpression" || grand?.type === "TaggedTemplateExpression") return false;
  if (parent.type === "CallExpression" && isNode(parent.callee)) {
    const callee = parent.callee as Node & { property?: Node & { name?: string } };
    if (callee.type === "MemberExpression" && callee.property?.name && LOOKUPS.has(callee.property.name)) return false;
  }
  if (parent.type === "JSXAttribute") {
    const name = parent.name as Node & { name?: string };
    if (name.name && (NAMING_ATTRIBUTES.has(name.name) || name.name.startsWith("data-"))) return false;
  }
  return true;
}

export type Brand = { file: string; line: number; text: string; edits: Edit[] };

/** Every string, template part and JSX text in `code` that says Threebot where people read it. */
export function brandedParts(code: string, file: string, parse: Parse) {
  const parts: (Edit & { raw: string })[] = [];
  const visit = (node: unknown, parent?: Node, grand?: Node) => {
    if (Array.isArray(node)) return node.forEach((child) => visit(child, parent, grand));
    if (!isNode(node)) return;
    const raw =
      (node.type === "Literal" && typeof node.value === "string") ||
      node.type === "JSXText" ||
      node.type === "TemplateElement"
        ? code.slice(node.start, node.end)
        : undefined;
    if (raw !== undefined && raw.includes("hreebot") && isSaid(node, parent, grand)) {
      parts.push({ start: node.start, end: node.end, to: brandText(raw), raw });
    }
    for (const [key, child] of Object.entries(node))
      if (key !== "type" && typeof child === "object") visit(child, node, parent);
  };
  visit(parse(code, { lang: langOf(file) }));
  return parts.filter((part) => part.to !== part.raw).toSorted((a, b) => a.start - b.start);
}

/** `code` with every visible Threebot said as Kinbot, and where each one was. */
export function brandSource(code: string, file: string, parse: Parse) {
  const changed = brandedParts(code, file, parse);
  const lineOf = (index: number) => code.slice(0, index).split("\n").length;
  const brands: Brand[] = changed.map((part) => ({
    file,
    line: lineOf(part.start),
    text: part.raw,
    edits: brandEdits(part.raw),
  }));
  let out = "";
  let at = 0;
  for (const part of changed) {
    out += code.slice(at, part.start) + part.to;
    at = part.end;
  }
  return { code: out + code.slice(at), brands, changed: changed.length > 0 };
}

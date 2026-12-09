// finds the words of the interface that are written in a source file instead of looked up with t(). The test that keeps
// translated screens translated (i18n.test.mts) and a lever for the person migrating the next screen:
//   node web/tests/i18n-scan.mts <file>...      lists each English string with its line
// It reads the file with the parser Vite already ships (rolldown's oxc), so JSX text, text attributes and sentence-like
// string literals are found by what they are, not by a regex over text. A string that is not for the reader says so with a
// comment, `i18n-ok`, on its line or the line above; a part of a file that is not translated yet sits between
// `i18n-todo:start` and `i18n-todo:end` comments (the list shrinks, never grows: see the test).
import { readFileSync } from "node:fs";
import { parseSync } from "rolldown/utils";

export type Finding = { line: number; text: string };

/** Names that are the same in every language. */
const BRANDS = [
  "Kinbot",
  "T3 Code",
  "T3",
  "Claude",
  "Codex",
  "ChatGPT",
  "OpenAI",
  "Anthropic",
  "Gemini",
  "Google",
  "GitHub",
  "Chrome",
  "Chromium",
  "Edge",
  "Brave",
  "Firefox",
  "Safari",
  "iPhone",
  "Android",
  "OpenCode",
  "Kiro",
  "Cursor",
  "Grok",
  "Mac",
  "Linux",
  "Windows",
];
const BRAND = new RegExp(`\\b(?:${BRANDS.map((name) => name.replace(/ /g, "\\s")).join("|")})\\b`, "gu");

/** The attributes whose string is read by a person (or a screen reader). */
const TEXT_ATTRIBUTES = new Set([
  "title",
  "aria-label",
  "aria-description",
  "placeholder",
  "alt",
  "label",
  "tooltip",
  "hint",
  "description",
]);

/** Whether a string carries words for the reader: a sentence or a capitalised phrase, not an identifier, a class list or a brand. */
function readable(text: string): boolean {
  const words = text.replace(BRAND, " ").replace(/\{[^}]*\}/g, " ");
  if (!/\p{L}{2,}/u.test(words)) return false;
  return true;
}

/** The object keys whose string is a word for the reader: a lone capitalised word under one of them is a label too ("Approve"). */
const TEXT_KEYS = new Set([
  "label",
  "title",
  "text",
  "hint",
  "detail",
  "sub",
  "description",
  "placeholder",
  "message",
  "outcome",
  "body",
  "heading",
  "summary",
  "tooltip",
]);

/** A string literal outside an attribute is flagged when it reads as prose: it starts with a capital and has a space, or ends like a sentence. */
function prose(text: string): boolean {
  if (!readable(text)) return false;
  const trimmed = text.trim();
  if (/^[a-z][\w-]*(?:\.[\w-]*)+$/.test(trimmed)) return false; // a key
  if (/^[a-z0-9_.:/#@-]/.test(trimmed) && !/[.!?…]$/.test(trimmed)) return false;
  return /^\p{Lu}\p{Ll}+[\s'’,]/u.test(trimmed) || /^\p{Lu}[\p{L}]*\s\p{L}/u.test(trimmed) || /[.!?…]$/.test(trimmed);
}

type AstNode = { type: string; start: number; end: number; [key: string]: unknown };
const isNode = (value: unknown): value is AstNode =>
  !!value && typeof value === "object" && typeof (value as AstNode).type === "string";

/** The findings of one file's source, `path` only for the parser to know TSX from TS. */
export function scanSource(path: string, source: string): Finding[] {
  const { program, errors } = parseSync(path, source);
  if (errors.length) throw new Error(`${path}: ${errors[0]!.message}`);
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") lineStarts.push(i + 1);
  const lineOf = (offset: number) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (lineStarts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
  const lines = source.split("\n");
  // `i18n-todo:start` … `i18n-todo:end` fences the parts of a migrated file that are not translated yet.
  const todo = new Set<number>();
  let fenced = false;
  lines.forEach((text, index) => {
    if (/i18n-todo:start/.test(text)) fenced = true;
    if (fenced) todo.add(index + 1);
    if (/i18n-todo:end/.test(text)) fenced = false;
  });
  const marked = (line: number) =>
    todo.has(line) || /i18n-ok/.test(lines[line - 1] ?? "") || /i18n-ok/.test(lines[line - 2] ?? "");
  const found: Finding[] = [];
  const add = (node: AstNode, text: string) => {
    const line = lineOf(node.start);
    if (!marked(line)) found.push({ line, text: text.trim().replace(/\s+/g, " ") });
  };

  const walk = (node: AstNode, parents: AstNode[]) => {
    const parent = parents[parents.length - 1];
    // Types, imports and keys are never words on the screen.
    if (node.type.startsWith("TS") || node.type === "ImportDeclaration" || node.type === "ExportAllDeclaration") return;
    if (node.type === "ExportNamedDeclaration" && node.source) return;
    if (node.type === "JSXText") {
      const text = String(node.value);
      // A command in <code> is typed as it is, in every language.
      const inCode =
        parent?.type === "JSXElement" &&
        isNode(parent.openingElement) &&
        isNode(parent.openingElement.name) &&
        ["code", "kbd"].includes(String(parent.openingElement.name.name));
      if (!inCode && readable(text)) add(node, text);
      return;
    }
    if (node.type === "JSXAttribute") {
      const name = isNode(node.name) ? String(node.name.name ?? "") : "";
      const value = node.value;
      if (
        isNode(value) &&
        value.type === "Literal" &&
        typeof value.value === "string" &&
        TEXT_ATTRIBUTES.has(name) &&
        readable(value.value)
      ) {
        add(value, value.value);
        return;
      }
    }
    if (node.type === "CallExpression") {
      const callee = node.callee;
      // t("key") is the point; console.* and `new Error` for the developer are not for the reader.
      if (isNode(callee) && callee.type === "Identifier" && callee.name === "t") return;
      if (
        isNode(callee) &&
        callee.type === "MemberExpression" &&
        isNode(callee.object) &&
        callee.object.name === "console"
      )
        return;
    }
    if (node.type === "Literal" && typeof node.value === "string") {
      const isKey =
        parent &&
        (parent.type === "Property" || parent.type === "MethodDefinition" || parent.type === "PropertyDefinition") &&
        parent.key === node &&
        !parent.computed;
      const isCase = parent?.type === "SwitchCase" && parent.test === node;
      const isDirective = parent?.type === "ExpressionStatement" && typeof parent.directive === "string";
      if (!isKey && !isCase && !isDirective && parent?.type !== "JSXAttribute" && prose(node.value))
        add(node, node.value);
      // A lone capitalised word is a label when it is a text key's value, shown in JSX, or returned ("Approve", "Done").
      else if (
        !isKey &&
        parent?.type !== "BinaryExpression" &&
        /^\p{Lu}\p{Ll}{2,}$/u.test(node.value) &&
        readable(node.value)
      ) {
        const keyName =
          parent?.type === "Property" && isNode(parent.key) ? String(parent.key.name ?? parent.key.value ?? "") : "";
        const shown = parents.some((ancestor) => ancestor.type === "JSXExpressionContainer");
        if (
          TEXT_KEYS.has(keyName) ||
          shown ||
          parent?.type === "ReturnStatement" ||
          (parent?.type === "ConditionalExpression" &&
            parents.some(
              (ancestor) =>
                ancestor.type === "ReturnStatement" ||
                (ancestor.type === "Property" && TEXT_KEYS.has(String(isNode(ancestor.key) ? ancestor.key.name : ""))),
            ))
        )
          add(node, node.value);
      }
      if (parent?.type === "JSXAttribute") {
        const name = isNode(parent.name) ? String(parent.name.name ?? "") : "";
        if (
          !TEXT_ATTRIBUTES.has(name) &&
          prose(node.value) &&
          /\s/.test(node.value) &&
          !/^(?:[a-z0-9:_/-]+\s*)+$/.test(node.value)
        )
          add(node, node.value);
      }
      return;
    }
    if (node.type === "TemplateLiteral") {
      const quasis = (node.quasis as AstNode[]).map((quasi) =>
        String((quasi.value as { cooked?: string }).cooked ?? ""),
      );
      const text = quasis.join(" ");
      if (prose(quasis.join("").replace(/\s+/g, " ").trim() || text)) add(node, quasis.join("{}"));
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "type" || key === "start" || key === "end") continue;
      const next = [...parents, node];
      if (Array.isArray(value)) for (const child of value) if (isNode(child)) walk(child, next);
      if (isNode(value)) walk(value, next);
    }
  };
  walk(program as unknown as AstNode, []);
  return found.toSorted((a, b) => a.line - b.line);
}

export function scanFile(path: string): Finding[] {
  return scanSource(path, readFileSync(path, "utf8"));
}

if (import.meta.main) {
  let total = 0;
  for (const file of process.argv.slice(2)) {
    const findings = scanFile(file);
    total += findings.length;
    for (const finding of findings) console.log(`${file}:${finding.line}  ${finding.text}`);
  }
  console.log(`${total} string${total === 1 ? "" : "s"} without a key`);
  process.exitCode = total ? 1 : 0;
}

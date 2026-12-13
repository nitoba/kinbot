// (#302) A phone number in a reply is a link a finger can call. Only what clearly is one: a "+" with its country code, an area
// code in parentheses, or the Brazilian "21 99999-1234"; with 10 to 15 digits. Prices, dates and ids stay text, and so does
// anything in code or already in a link.
import type { Link, Nodes, PhrasingContent, Root, Text } from "mdast";

const PHONE =
  /(?<![\p{L}\p{N}+])(?:\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?\d{1,5}(?:[\s.-]\d{1,5}){1,4}|\(\d{2,3}\)\s?\d{4,5}-\d{4}|\d{2}\s\d{4,5}-\d{4})(?![\p{L}\p{N}])/gu;

/** The `tel:` address of a number as written, or null when it doesn't have the digits of one. */
export function telLink(written: string): string | null {
  const digits = written.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) return null;
  return `tel:${written.trim().startsWith("+") ? "+" : ""}${digits}`;
}

function split(node: Text): PhrasingContent[] {
  const parts: PhrasingContent[] = [];
  let offset = 0;
  for (const match of node.value.matchAll(PHONE)) {
    const url = telLink(match[0]);
    if (!url) continue;
    if (match.index > offset) parts.push({ type: "text", value: node.value.slice(offset, match.index) });
    const link: Link = { type: "link", url, children: [{ type: "text", value: match[0] }] };
    parts.push(link);
    offset = match.index + match[0].length;
  }
  if (!parts.length) return [node];
  if (offset < node.value.length) parts.push({ type: "text", value: node.value.slice(offset) });
  return parts;
}

function visit(node: Nodes) {
  switch (node.type) {
    case "code":
    case "inlineCode":
    case "link":
    case "linkReference":
    case "image":
      return;
    case "paragraph":
    case "heading":
    case "emphasis":
    case "strong":
    case "delete":
    case "tableCell":
    case "listItem":
      if (node.type !== "listItem")
        node.children = node.children.flatMap((child) => (child.type === "text" ? split(child) : [child]));
      break;
  }
  if ("children" in node) for (const child of node.children) visit(child as Nodes);
}

export function remarkPhoneLinks() {
  return (tree: Root) => visit(tree);
}

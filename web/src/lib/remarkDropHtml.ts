import type { Nodes, Root } from "mdast";

/**
 * Bots never get to write HTML into a message: raw HTML in their Markdown is dropped, block or inline, and the
 * text around it stays. (Streamdown shows raw HTML as literal text unless its sanitizing pipeline is on, and ours
 * is Markdown-only, so the drop happens in the tree.)
 */
export function remarkDropHtml() {
  const clean = (node: Nodes) => {
    if (!("children" in node)) return;
    node.children = (node.children as Nodes[]).filter((child) => child.type !== "html") as typeof node.children;
    for (const child of node.children as Nodes[]) clean(child);
  };
  return (tree: Root) => {
    clean(tree);
  };
}

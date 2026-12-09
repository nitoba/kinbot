// fork (#67): turns the marks the gateway left in a message's text (`shared/fork-secret-mark.mts`) into spans the chat draws as a
// `SecretMark`. Text only: a mark inside a code block stays as the literal mark, which still says nothing about the value.
import type { Parent, Root, RootContent } from "mdast";
import { splitSecretMarks } from "../../../../shared/fork-secret-mark.mts";

type Slot = {
  type: "secretMark";
  data: { hName: "span"; hProperties: { "data-secret": string; className: string[] } };
  children: [];
};

const slot = (id: string): Slot => ({
  type: "secretMark",
  data: { hName: "span", hProperties: { "data-secret": id, className: ["kin-secret-slot"] } },
  children: [],
});

function walk(node: Parent) {
  const next: RootContent[] = [];
  for (const child of node.children) {
    if (child.type === "text" && child.value.includes("⟦")) {
      for (const part of splitSecretMarks(child.value)) {
        next.push(
          "secret" in part ? (slot(part.secret) as unknown as RootContent) : { type: "text", value: part.text },
        );
      }
      continue;
    }
    if ("children" in child && Array.isArray(child.children)) walk(child as Parent);
    next.push(child);
  }
  node.children = next as Parent["children"];
}

export function remarkSecretMarks() {
  return (tree: Root) => walk(tree);
}

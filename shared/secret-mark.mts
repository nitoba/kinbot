// (#67) How a secret that was masked reads in text. The gateway swaps a secret it knows (a Vault value, a Kinbot token, a
// token-shaped string) for this mark before the text goes to a page, the audit or a log; the page turns the mark into a chip
// with a Show button. The id is a keyed hash of the value, so the same secret is always the same mark and the mark says
// nothing about the value (not its length either: the dots are always eight).
export const REVEAL_MS = 10_000;

const DOTS = "••••••••";
const ID = "[0-9a-f]{12}";

/** The mark for one secret. */
export const secretMark = (id: string) => `⟦${DOTS}·${id}⟧`;

/** A fresh global matcher for marks (capture 1 is the id); never shared, since a global regex keeps its position. */
export const secretMarkPattern = () => new RegExp(`⟦${DOTS}·(${ID})⟧`, "gu");

export const SECRET_ID = new RegExp(`^${ID}$`, "u");

/** Whether an address has a secret hidden in it: opened as it reads here, it would go nowhere. A browser may have encoded the mark. */
export const hidesSecret = (url: string) => /⟦|%E2%9F%A6/iu.test(url);

export type MarkedPart = { text: string } | { secret: string };

/** `text` cut at its marks: the text between them, and each mark's id. A text with no mark is one part. */
export function splitSecretMarks(text: string): MarkedPart[] {
  if (!text.includes("⟦")) return [{ text }];
  const parts: MarkedPart[] = [];
  let from = 0;
  for (const match of text.matchAll(secretMarkPattern())) {
    if (match.index > from) parts.push({ text: text.slice(from, match.index) });
    parts.push({ secret: match[1] });
    from = match.index + match[0].length;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}

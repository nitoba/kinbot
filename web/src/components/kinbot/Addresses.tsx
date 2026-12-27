import { Fragment } from "react";

const ADDRESS = /[^\s@“”"‘’(),;<>]+@[^\s@“”"‘’(),;<>]+/gu;
/** Before its "@" and its dots; not the one that ends the sentence. */
const PIECES = /(?=@|\.[\p{L}\p{N}])/u;

/**
 * A text whose e-mail addresses may break before their "@" and their dots, and so not in the middle of a name. The places are `<wbr>`,
 * which leave nothing in what a person copies.
 */
export function Addresses({ text }: { text: string }) {
  const parts: string[] = [];
  let from = 0;
  for (const found of text.matchAll(ADDRESS)) {
    const [first = "", ...rest] = found[0].split(PIECES);
    parts.push(text.slice(from, found.index) + first, ...rest);
    from = found.index + found[0].length;
  }
  parts.push(`${parts.pop() ?? ""}${text.slice(from)}`);
  return parts.map((part, at) => (
    <Fragment key={at}>
      {at > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

import { Fragment } from "react";

/** An address with what is written against it: its quotes, a comma. */
const ADDRESS = /[^\s@]+@[^\s@]+/gu;
/** Before its "@" and its dots; not the one that ends the sentence. */
const PIECES = /(?=@|\.[\p{L}\p{N}])/u;

/**
 * A text whose e-mail addresses stay whole: one goes to the next line when it fits there, and else breaks before its "@" and its dots,
 * not in the middle of a name. The places are `<wbr>`, which leave nothing in what a person copies.
 */
export function Addresses({ text }: { text: string }) {
  const parts = [];
  let from = 0;
  for (const found of text.matchAll(ADDRESS)) {
    const pieces = found[0].split(PIECES).map((piece, at) => (
      <Fragment key={at}>
        {at > 0 && <wbr />}
        {piece}
      </Fragment>
    ));
    // Alone it has the line already, and may end in "…".
    const alone = found[0].length === text.length;
    parts.push(
      text.slice(from, found.index),
      <span key={found.index} className={alone ? undefined : "inline-block max-w-full"}>
        {pieces}
      </span>,
    );
    from = found.index + found[0].length;
  }
  return [...parts, text.slice(from)];
}

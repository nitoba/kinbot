// Who a call writes to and what a whole e-mail says (RFC 822, usually base64), for the approval card. The rule is that nothing
// disappears: a piece of a recipient list is either exactly one clean address or it is kept as it was written, and whatever of a
// formatted version can't be shown as text is said to be there. Programs disagree on odd addresses, so none is guessed at here.
import PostalMime from "postal-mime";
import { parseHTML } from "linkedom";

/** One piece of a recipient list: an address with the name beside it, or, when it isn't exactly that, what was written. */
export type Recipient = { address: string; name: string } | { raw: string };
export type Mail = {
  to: { header: "to" | "cc" | "bcc"; people: Recipient[] }[];
  /** Lines among the headers that aren't one: a program may read a recipient in them. */
  odd: string[];
  subject: string;
  /** The words of the plain version; null when there is none. */
  text: string | null;
  /** The words of the formatted (HTML) version, which most programs show in place of the plain one; null when there is none. */
  html: string | null;
  /** What of the formatted version isn't in its words: "more" (pictures, styles, fields…), or "all" when it was too big to read. */
  beyond: "more" | "all" | null;
  files: { name: string; type: string; bytes: number }[];
};

/** Past these a formatted version is said to be there and not read: reading it would hold the gateway. */
const MAX_HTML = 200_000;
const MAX_TAGS = 5_000;
const MAX_HEADERS = 100_000;
const MAX_LIST = 50_000;

const ATOM = "[\\p{L}\\p{N}!#$%&'*+/=?^_`{|}~-]+";
const ADDRESS = `${ATOM}(?:\\.${ATOM})*@[\\p{L}\\p{N}-]+(?:\\.[\\p{L}\\p{N}-]+)+`;
const ALONE = new RegExp(`^(${ADDRESS})$`, "u");
/** "Ana Souza" <ana@x>, or the same without the quotes. A coded word ("=?utf-8?…?=") or a comment is none of these. */
const NAMED = new RegExp(`^(?:"([^"\\\\]*)"|([\\p{L}\\p{N}][\\p{L}\\p{N} .'_-]*))?\\s*<(${ADDRESS})>$`, "u");

/** The pieces of a recipient list, in order: every one of them, whatever it is. What comes after a very long list is one more. */
export function recipientsIn(value: string): Recipient[] {
  if (value.length > MAX_LIST)
    return [...recipientsIn(value.slice(0, MAX_LIST)), { raw: value.slice(MAX_LIST).trim() || "…" }];
  const pieces: string[] = [];
  let from = 0;
  let quoted = false;
  for (let at = 0; at < value.length; at++) {
    const one = value[at];
    if (one === '"') quoted = !quoted;
    else if (one === "," && !quoted) {
      pieces.push(value.slice(from, at));
      from = at + 1;
    }
  }
  pieces.push(value.slice(from));
  return pieces.flatMap((piece): Recipient[] => {
    const text = piece.trim();
    if (!text) return [];
    if (text.length <= 1_000) {
      const alone = ALONE.exec(text);
      if (alone) return [{ address: alone[1]!, name: "" }];
      const named = NAMED.exec(text);
      const name = (named?.[1] ?? named?.[2] ?? "").replace(/\s+/g, " ").trim();
      // A name too long to show, or with a coded word in it, isn't one that can be shown clean.
      if (named && name.length <= 80 && !name.includes("=?")) return [{ address: named[3]!, name }];
    }
    return [{ raw: text }];
  });
}

/** The bytes of the message a `raw` value holds: base64 (either alphabet), or the message itself. */
function bytesOf(raw: string): Buffer | null {
  if (raw.length >= 16 && !/[^A-Za-z0-9+/_\-=\s]/.test(raw)) return Buffer.from(raw, "base64");
  return /^[\w-]+[ \t]*:/.test(raw.trimStart()) ? Buffer.from(raw.trimStart(), "utf8") : null;
}

/** The recipients its headers name, read here line by line: every line of them is a header, the rest of one, or odd. */
function headersOf(bytes: Buffer): Pick<Mail, "to" | "odd"> | null {
  const start = bytes.subarray(0, MAX_HEADERS + 4).toString("utf8");
  const end =
    /(?:\r\n|\n|\r(?!\n))(?:\r\n|\n|\r(?!\n))/.exec(start)?.index ?? (bytes.length <= MAX_HEADERS ? start.length : -1);
  if (end < 0) return null;
  const lines: string[] = [];
  const odd: string[] = [];
  for (const line of start.slice(0, end).split(/\r\n|\n|\r/)) {
    if (/^[ \t]/.test(line) && lines.length) lines[lines.length - 1] += ` ${line.trim()}`;
    else if (/^[!-9;-~]+[ \t]*:/.test(line)) lines.push(line);
    else odd.push(line);
  }
  const to: Mail["to"] = [];
  // Every line of each header: a program may use them all, so the first one isn't the answer.
  for (const line of lines) {
    const found = /^(?:resent-)?(to|cc|bcc)[ \t]*:(.*)$/isu.exec(line);
    if (found?.[2]!.trim()) to.push({ header: found[1]!.toLowerCase() as "to", people: recipientsIn(found[2]!) });
  }
  return { to, odd: odd.filter((line) => line.trim()) };
}

/** What plain text can say in full. Anything else in a formatted version may show, hide or add something. */
const PLAIN_TAGS = new Set(
  "html head body meta p br div span b strong i em u s small sub sup a ul ol li dl dt dd h1 h2 h3 h4 h5 h6 blockquote pre code hr table thead tbody tfoot tr td th center".split(
    " ",
  ),
);
const BLOCKS = "br,p,div,tr,li,dt,dd,h1,h2,h3,h4,h5,h6,blockquote,pre,hr";

/** All the words in it, those a style hides included, and whether there is more to it than words. */
function wordsOf(html: string): Pick<Mail, "html" | "beyond"> {
  if (html.length > MAX_HTML || (html.match(/</g)?.length ?? 0) > MAX_TAGS) return { html: "", beyond: "all" };
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  // A comment is shown by some programs (Outlook's "[if mso]").
  let more = /<!--|<!\[/.test(html);
  for (const one of document.querySelectorAll("*")) {
    const tag = one.localName.toLowerCase();
    if (!PLAIN_TAGS.has(tag)) more = true;
    for (const { name, value } of one.attributes)
      if (
        !(tag === "a" && name === "href") &&
        !(
          tag === "meta" &&
          (name === "charset" || /^text\/html/i.test(value) || value.toLowerCase() === "content-type")
        )
      )
        more = true;
  }
  for (const one of document.querySelectorAll("script,style,template")) one.remove();
  for (const one of document.querySelectorAll(BLOCKS)) one.after(document.createTextNode("\n"));
  for (const link of document.querySelectorAll("a[href]"))
    if (link.getAttribute("href") !== link.textContent?.trim())
      link.after(document.createTextNode(` (${link.getAttribute("href")})`));
  const words = (document.documentElement.textContent ?? "")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
  return { html: words, beyond: more ? "more" : null };
}

/** The message, or null when it can't be read as one that goes to somebody. */
export async function readMail(raw: string): Promise<Mail | null> {
  const bytes = bytesOf(raw);
  const headers = bytes && headersOf(bytes);
  if (!headers?.to.length) return null;
  // A message inside this one is a part of it, listed as the others are.
  const mail = await PostalMime.parse(bytes!, {
    forceRfc822Attachments: true,
    maxPartCount: 1_000,
    maxNestingDepth: 50,
  }).catch(() => null);
  if (!mail) return null;
  return {
    ...headers,
    subject: mail.subject ?? "",
    text: mail.text === undefined ? null : mail.text.trim(),
    ...(mail.html === undefined ? { html: null, beyond: null } : wordsOf(mail.html)),
    files: mail.attachments.map(({ filename, mimeType, content }) => ({
      name: filename ?? "",
      type: mimeType,
      bytes: typeof content === "string" ? content.length : content.byteLength,
    })),
  };
}

/** Whether the two versions say the same words: then the formatted one needs no showing of its own. */
export const sameWords = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

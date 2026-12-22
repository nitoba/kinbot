// An e-mail a call sends whole in one value (RFC 822, usually base64), read as the program that receives it reads it: who it goes to,
// address by address, its words, its formatted version and every part that isn't text. What can't be read is said, never left out.
import PostalMime, { addressParser, decodeWords } from "postal-mime";
import { parseHTML } from "linkedom";

export type MailAddress = { address: string; name: string };
export type Mail = {
  to: {
    header: "to" | "cc" | "bcc";
    people: MailAddress[];
    /** The header as written, when no address could be read in it. */ raw?: string;
  }[];
  subject: string;
  /** The words of the plain version; null when there is none. */
  text: string | null;
  /** The words of the formatted (HTML) version, which most programs show in place of the plain one; null when there is none. */
  html: string | null;
  files: { name: string; type: string; bytes: number }[];
};

/** Past this, a formatted version is said to be there and not read. */
const MAX_HTML = 1_000_000;

/** The bytes of the message a `raw` value holds: base64 (either alphabet), or the message itself. */
function bytesOf(raw: string): Buffer | null {
  if (/^[A-Za-z0-9+/_\-=\s]{16,}$/.test(raw)) return Buffer.from(raw, "base64");
  return /^[\w-]+[ \t]*:/.test(raw.trimStart()) ? Buffer.from(raw.trimStart(), "utf8") : null;
}

/** One header's addresses, each whole. A group's members count one by one. */
export function addressesIn(value: string): MailAddress[] {
  return addressParser(value, { flatten: true }).flatMap((one) =>
    one.address ? [{ address: one.address, name: decodeWords(one.name ?? "") }] : [],
  );
}

/** All the words a person could read in it, those a style hides included. */
function wordsOf(html: string): string {
  if (html.length > MAX_HTML) return "";
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  for (const one of document.querySelectorAll("script,style,title,template")) one.remove();
  for (const one of document.querySelectorAll("br,p,div,tr,li,h1,h2,h3,h4,h5,h6"))
    one.after(document.createTextNode("\n"));
  for (const link of document.querySelectorAll("a[href]"))
    if (link.getAttribute("href") !== link.textContent?.trim())
      link.after(document.createTextNode(` (${link.getAttribute("href")})`));
  return (document.documentElement.textContent ?? "")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

/** The message, or null when it can't be read as one that goes to somebody. */
export async function readMail(raw: string): Promise<Mail | null> {
  const bytes = bytesOf(raw);
  if (!bytes) return null;
  // A message inside this one is a part of it, listed as the others are.
  const mail = await PostalMime.parse(bytes, {
    forceRfc822Attachments: true,
    maxPartCount: 1_000,
    maxNestingDepth: 50,
  }).catch(() => null);
  if (!mail) return null;
  const to: Mail["to"] = [];
  // Every line of each header: a program may use them all, so the first one isn't the answer.
  for (const { key, value } of mail.headers) {
    const header = /^(?:resent-)?(to|cc|bcc)$/.exec(key.trim())?.[1] as "to" | undefined;
    if (!header || !value.trim()) continue;
    const people = addressesIn(value);
    to.push({ header, people, ...(people.length ? {} : { raw: decodeWords(value) }) });
  }
  if (!to.length) return null;
  const html = mail.html === undefined ? null : wordsOf(mail.html);
  return {
    to,
    subject: mail.subject ?? "",
    text: mail.text === undefined ? null : mail.text.trim(),
    html,
    files: mail.attachments.map(({ filename, mimeType, content }) => ({
      name: filename ?? "",
      type: mimeType,
      bytes: typeof content === "string" ? content.length : content.byteLength,
    })),
  };
}

/** Whether the two versions say the same words: then the formatted one needs no showing of its own. */
export const sameWords = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

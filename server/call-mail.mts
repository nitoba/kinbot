// Whole e-mails (RFC 822, in base64) that a call carries in one value, for the approval card. Programs disagree on how to read an
// odd one: where a line ends, what comes after the padding, which of two headers counts. So none is guessed at: only an e-mail every
// program reads alike is taken, the one ordinary libraries write, and any other is refused before it is put up for approval.
// Of a recipient list nothing disappears either: a piece is exactly one address, or it is kept as it was written.
import PostalMime, { decodeWords } from "postal-mime";
import { parseHTML } from "linkedom";
import { CallRefused } from "./call-caps.mts";

/** One piece of a recipient list: an address with the name beside it, or, when it isn't exactly that, what was written. */
export type Recipient = { address: string; name: string } | { raw: string };
/** The headers that say who an e-mail goes to, is from, or is answered to. */
export const PEOPLE_HEADERS = ["to", "cc", "bcc", "apparently-to", "from", "sender", "reply-to"] as const;
export type PeopleHeader = (typeof PEOPLE_HEADERS)[number];
export type Mail = {
  people: Partial<Record<PeopleHeader, Recipient[]>>;
  subject: string;
  /** The words of the plain version; null when there is none. */
  text: string | null;
  /** The words of the formatted (HTML) version, which most programs show in place of the plain one; null when there is none. */
  html: string | null;
  /** Whether the formatted version has more than words: pictures, styles, fields… */
  beyond: boolean;
  files: { name: string; type: string; bytes: number }[];
};

const refuse = (why: string) =>
  new CallRefused(
    `This e-mail can't be put up for approval: ${why}. Nothing ran. Write it again simply, with an ordinary e-mail library, or use the tool's separate to, subject and body fields if it has them.`,
  );

// ---------- the only form that is taken ----------

const MAX_HEADERS = 100_000;
const MAX_PARTS = 100;
const MAX_NESTED = 6;
const MAX_HTML = 1_000_000;

/** Strict base64, of either alphabet: its padding only at the end, nothing after it, and lines broken only as encoders do. */
export function strictBase64(value: string): Buffer | null {
  const text = value.replace(/\r?\n/g, "");
  if (!text || /[^A-Za-z0-9+/=_-]/.test(text)) return null;
  const digits = text.replace(/={1,2}$/, "");
  if (digits.includes("=") || (digits.length !== text.length && text.length % 4 !== 0)) return null;
  if (/[+/]/.test(digits) && /[-_]/.test(digits)) return null;
  const bytes = Buffer.from(digits, "base64url");
  // Written again it must be the same: no leftover bits, no half letter.
  return bytes.toString("base64url") === digits.replaceAll("+", "-").replaceAll("/", "_") ? bytes : null;
}

/** Headers that must not be there twice: which one counts is up to who reads. */
const ONCE = new Set<string>([
  ...PEOPLE_HEADERS,
  "subject",
  "date",
  "message-id",
  "mime-version",
  "content-type",
  "content-transfer-encoding",
  "content-disposition",
]);
type Headers = Map<string, string>;

/** A header block, whole: each line a field or the rest of one. */
function headersOf(lines: readonly string[]): Headers {
  const fields: string[] = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line)) {
      if (!fields.length || !line.trim()) throw refuse("one of its header lines is broken in an odd place");
      fields[fields.length - 1] += line.replace(/^[ \t]+/, " ");
    } else if (/^[!-9;-~]+:/.test(line)) fields.push(line);
    else throw refuse("one of its header lines isn't a header");
  }
  const headers: Headers = new Map();
  for (const field of fields) {
    const at = field.indexOf(":");
    const name = field.slice(0, at).toLowerCase();
    if (name.startsWith("resent-")) throw refuse(`it has a ${name} header`);
    if (ONCE.has(name) && headers.has(name)) throw refuse(`it has the ${name} header twice`);
    headers.set(name, field.slice(at + 1).trim());
  }
  return headers;
}

/** The alphabets every program has. Others ("utf-7") hide one text in another. */
const CHARSETS =
  /^(utf-?8|us-ascii|ascii|iso-8859-\d{1,2}|latin1|windows-125\d|gb2312|gbk|gb18030|big5|shift_jis|euc-(jp|kr)|koi8-[ru])$/i;

/** A part, down to the ones inside it: its headers whole, and its content written in a way every program undoes alike. */
function checkPart(lines: readonly string[], count: { parts: number }, depth: number): Headers {
  if (++count.parts > MAX_PARTS || depth > MAX_NESTED) throw refuse("it has too many parts");
  const end = lines.indexOf("");
  if (end < 0) throw refuse("its headers don't end with an empty line");
  const headers = headersOf(lines.slice(0, end));
  const body = lines.slice(end + 1);
  const type = headers.get("content-type") ?? "";
  if (type && !/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+\s*(;|$)/.test(type))
    throw refuse("the type of one of its parts can't be read");
  const encoding = (headers.get("content-transfer-encoding") ?? "7bit").toLowerCase();
  if (/^multipart\//i.test(type)) {
    const named = [...type.matchAll(/;\s*boundary\s*=\s*(?:"([^"\\]{1,70})"|([^\s";]{1,70}))/gi)];
    const boundary = named[0]?.[1] ?? named[0]?.[2];
    if (named.length !== 1 || !boundary || /\s$/.test(boundary) || /boundary\*/i.test(type))
      throw refuse("where its parts begin and end can't be read");
    if (!/^(7bit|8bit|binary)$/.test(encoding)) throw refuse("its parts are encoded twice");
    const open = `--${boundary}`;
    const close = `${open}--`;
    const marks = body.flatMap((line, index) => (line === open || line === close ? [index] : []));
    // A line that only looks like a mark ("--x " or "--xy") is one to some programs.
    if (body.some((line) => line.startsWith(open) && line !== open && line !== close))
      throw refuse("where its parts begin and end can't be read");
    const last = marks.at(-1);
    if (marks.length < 2 || body[last!] !== close || marks.slice(0, -1).some((index) => body[index] === close))
      throw refuse("where its parts begin and end can't be read");
    if (body.slice(last! + 1).some((line) => line.trim())) throw refuse("it has something after its last part");
    for (let index = 0; index + 1 < marks.length; index++)
      checkPart(body.slice(marks[index]! + 1, marks[index + 1]), count, depth + 1);
    return headers;
  }
  if (encoding === "base64") {
    const text = body.join("").trimEnd();
    if (text && !strictBase64(text)) throw refuse("one of its files isn't written in clean base64");
  } else if (!/^(7bit|8bit|quoted-printable)$/.test(encoding))
    throw refuse("one of its parts is encoded in an unknown way");
  else if (encoding === "quoted-printable" && body.some((line) => /=(?![0-9A-Fa-f]{2}|$)/.test(line)))
    throw refuse("one of its parts isn't written in clean quoted-printable");
  if (/^text\//i.test(type)) {
    const charset = /;\s*charset\s*=\s*"?([\w.:-]+)/i.exec(type)?.[1] ?? "us-ascii";
    if (!CHARSETS.test(charset)) throw refuse("one of its parts is in an alphabet few programs read");
  }
  return headers;
}

/** The e-mail's own headers, when it is one every program reads alike; throws what is wrong with it. */
function canonical(bytes: Buffer): Headers {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw refuse("it has letters that aren't UTF-8");
  }
  if (text.includes("\0")) throw refuse("it has a character that means nothing in an e-mail");
  const crlf = text.includes("\r");
  if (crlf ? /\r(?!\n)|(?<!\r)\n/.test(text) : false) throw refuse("its lines don't all end the same way");
  const lines = text.split(crlf ? "\r\n" : "\n");
  const end = lines.indexOf("");
  if (end === 0) throw refuse("it starts with an empty line");
  if (lines.slice(0, end < 0 ? lines.length : end).reduce((sum, line) => sum + line.length, 0) > MAX_HEADERS)
    throw refuse("its headers are too long");
  return checkPart(lines, { parts: 0 }, 0);
}

// ---------- who it goes to ----------

const ATOM = "[\\p{L}\\p{N}!#$%&'*+/=?^_`{|}~-]+";
const ADDRESS = `${ATOM}(?:\\.${ATOM})*@[\\p{L}\\p{N}-]+(?:\\.[\\p{L}\\p{N}-]+)+`;
const ALONE = new RegExp(`^(${ADDRESS})$`, "u");
/** "Ana Souza" <ana@x>, or the same without the quotes. A comment or anything else beside them is none of these. */
const NAMED = new RegExp(`^(?:"([^"\\\\]*)"|([\\p{L}\\p{N}][\\p{L}\\p{N} .'_-]*))?\\s*<(${ADDRESS})>$`, "u");
/** A name written only in coded words, as every library does with an accent. */
const CODED = new RegExp(`^((?:=\\?[\\w-]+\\?[BbQq]\\?[!->@-~]*\\?=\\s*)+)<(${ADDRESS})>$`, "u");

/** The pieces of a recipient list, in order: every one of them, whatever it is. */
export function recipientsIn(value: string): Recipient[] {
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
      const coded = CODED.exec(text);
      const named = coded ? null : NAMED.exec(text);
      const name = (coded ? decodeWords(coded[1]!) : (named?.[1] ?? named?.[2] ?? "")).replace(/ +/g, " ").trim();
      // A name too long to show, or that says an address or a code of its own, isn't one that can be shown clean.
      const clean = name.length <= 80 && !name.includes("=?") && !(coded && /[<>"@,;\p{Cc}]/u.test(name));
      const address = coded?.[2] ?? named?.[3];
      if (address && clean) return [{ address, name }];
    }
    return [{ raw: text }];
  });
}

// ---------- what it says ----------

/** What plain text can say in full. Anything else in a formatted version may show, hide or change something. */
const PLAIN_TAGS = new Set(
  "html head body meta p br div span b strong i em u a ul ol li dl dt dd h1 h2 h3 h4 h5 h6 blockquote pre code hr table thead tbody tfoot tr td th center".split(
    " ",
  ),
);
const BLOCKS = "br,p,div,tr,li,dt,dd,h1,h2,h3,h4,h5,h6,blockquote,pre,hr";

/** An attribute that shows nothing of its own. */
const isPlain = (tag: string, name: string, value: string) =>
  (tag === "a" && name === "href") ||
  (tag === "meta" && (name === "charset" || /^(text\/html|content-type$)/i.test(value)));

/** All the words in it, those a style hides included, and whether there is more to it than words. */
function wordsOf(html: string): { html: string; beyond: boolean } {
  if (html.length > MAX_HTML) throw refuse("its formatted version is too big to check");
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  // A comment is shown by some programs (Outlook's "[if mso]").
  let beyond = /<!--|<!\[/.test(html);
  for (const one of document.querySelectorAll("*")) {
    const tag = one.localName.toLowerCase();
    if (!PLAIN_TAGS.has(tag) || [...one.attributes].some(({ name, value }) => !isPlain(tag, name, value)))
      beyond = true;
  }
  for (const one of document.querySelectorAll("script,style,template")) one.remove();
  for (const one of document.querySelectorAll(BLOCKS)) one.after(document.createTextNode("\n"));
  for (const link of document.querySelectorAll("a[href]"))
    if (link.getAttribute("href") !== link.textContent?.trim())
      link.after(document.createTextNode(` (${link.getAttribute("href")})`));
  const words = (document.documentElement.textContent ?? "")
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return { html: words, beyond };
}

/** The e-mail these bytes are; throws when it isn't one every program reads alike. */
export async function readMail(bytes: Buffer): Promise<Mail> {
  const headers = canonical(bytes);
  const people: Mail["people"] = {};
  for (const name of PEOPLE_HEADERS) {
    const value = headers.get(name);
    if (value) people[name] = recipientsIn(value);
  }
  // A message inside this one is a part of it, listed as the others are.
  const mail = await PostalMime.parse(bytes, {
    forceRfc822Attachments: true,
    maxPartCount: MAX_PARTS * 2,
    maxNestingDepth: MAX_NESTED * 2,
  }).catch(() => {
    throw refuse("it can't be read");
  });
  return {
    people,
    subject: mail.subject ?? "",
    text: mail.text === undefined ? null : mail.text.trim(),
    ...(mail.html === undefined ? { html: null, beyond: false } : wordsOf(mail.html)),
    files: mail.attachments.map(({ filename, mimeType, content }) => ({
      name: filename ?? "",
      type: mimeType,
      bytes: typeof content === "string" ? content.length : content.byteLength,
    })),
  };
}

/** The names a whole e-mail goes by in a call. */
const RAW = new Set(
  "raw rawmessage rawemail rawmime mime mimemessage rfc822 rfc822message eml encodedmessage".split(" "),
);
/** Whether a text begins as an e-mail does, or has the lines that say who one goes to. */
const looksLikeMail = (text: string) =>
  /^[!-9;-~]+:[^\n]*\r?\n/.test(text) && /^(to|cc|bcc|from|subject|content-type|mime-version)[ \t]*:/im.test(text);

/**
 * The bytes of the whole e-mail a value is, or null when it is something else. One in a field for that must be in strict base64; one
 * that is only found to be an e-mail (loose base64, or its bare text there) is refused, as nobody can say how it will be read; so is
 * anything else there when the tool is one for messages (`mailTool`).
 */
export function mailIn(key: string, value: string, mailTool: boolean): Buffer | null {
  const forMail = RAW.has(key.toLowerCase().replace(/[^a-z0-9]/g, ""));
  if (!forMail && value.length < 40) return null;
  const bytes = strictBase64(value);
  if (bytes && looksLikeMail(bytes.subarray(0, MAX_HEADERS).toString("latin1"))) return bytes;
  const loose = /[^A-Za-z0-9+/=_\-\s]/.test(value.slice(0, 200)) ? "" : Buffer.from(value, "base64").toString("latin1");
  if (looksLikeMail(loose.slice(0, MAX_HEADERS))) throw refuse("it isn't written in clean base64");
  if (forMail && (mailTool || looksLikeMail(value.trimStart().slice(0, MAX_HEADERS))))
    throw refuse("it isn't an e-mail in base64");
  return null;
}

/** Whether the two versions say the same words: then the formatted one needs no showing of its own. */
export const sameWords = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

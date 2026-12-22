// Whole e-mails (RFC 822, in base64) that a call carries in one value, for the approval card. Programs disagree on how to read an
// odd one: where a line ends, what comes after the padding, which of two headers counts. So none is guessed at: only an e-mail every
// program reads alike is taken, the one ordinary libraries write, and any other is refused before it is put up for approval.
// Of a recipient list nothing disappears either: a piece is exactly one address, or it is kept as it was written.
import PostalMime, { decodeWords } from "postal-mime";
import { parseHTML } from "linkedom";
import { CallRefused } from "./call-caps.mts";

/** One piece of a recipient list: an address with the name beside it, or, when it isn't exactly that, what was written. */
export type Recipient = { address: string; name: string } | { raw: string };
/** The headers that say who an e-mail goes to, is from, is answered to, or is told that it was read. */
export const PEOPLE_HEADERS = [
  "to",
  "cc",
  "bcc",
  "apparently-to",
  "from",
  "sender",
  "reply-to",
  "mail-followup-to",
  "disposition-notification-to",
] as const;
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
  /**
   * What some programs show in place of the text, or do with it: another version (AMP) or an invitation. With its words when it is
   * text; null when it isn't.
   */
  others: { kind: "version" | "invite"; type: string; text: string | null }[];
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
/** Characters no header has: controls (a tab may fold a line), and what some programs take for the end of one. */
// oxlint-disable-next-line no-control-regex -- control characters are exactly what is looked for
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028\u2029]/;
/** Whether a coded word of a header hides one of those: decoded and written out again, it would start another header. */
const hidesControl = (value: string) =>
  [...value.matchAll(/=\?([\w-]+)(?:\*[\w-]*)?\?([BbQq])\?([^?]*)\?=/g)].some(([, charset, how, text]) => {
    const bytes = /b/i.test(how!) ? Buffer.from(text!, "base64") : bytesOfQuoted(text!);
    return CONTROL.test(new TextDecoder(CHARSETS.test(charset!) ? charset : "latin1").decode(bytes));
  });
/** What "=C3=A9" and the like stand for. */
const bytesOfQuoted = (text: string) =>
  Buffer.from(
    Buffer.from(text)
      .toString("latin1")
      .replace(/=([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
    "latin1",
  );

/** A header block, whole: each line a field or the rest of one. */
function headersOf(lines: readonly string[]): Headers {
  const fields: string[] = [];
  for (const line of lines) {
    if (CONTROL.test(line)) throw refuse("one of its header lines has a character that means nothing there");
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

/** The one alphabet a part says its text is in; throws when it says it in a way programs read differently. */
function charsetOf(type: string): string {
  const said = [...type.matchAll(/;\s*charset([^=;]*)=\s*(?:"([^"]*)"|([^\s;]*))/gi)];
  // "charset*=" is a second way to say it, that only some know.
  if (said.length > 1 || said[0]?.[1]!.trim()) throw refuse("one of its parts says its alphabet in an odd way");
  return said[0] ? (said[0][2] ?? said[0][3] ?? "") : "us-ascii";
}

/** The text of a part, as its encoding and alphabet say. */
function textOfPart(body: readonly string[], encoding: string, charset: string): string {
  let bytes: Buffer;
  if (encoding === "base64") bytes = strictBase64(body.join("").trimEnd()) ?? Buffer.alloc(0);
  else if (encoding === "quoted-printable") bytes = bytesOfQuoted(body.join("\n").replace(/=\n/g, ""));
  else bytes = Buffer.from(body.join("\n"));
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    throw refuse("one of its parts is in an alphabet few programs read");
  }
}

type Found = { parts: number; others: Mail["others"] };
/** A part, down to the ones inside it: its headers whole, and its content written in a way every program undoes alike. */
function checkPart(lines: readonly string[], count: Found, depth: number, version = false): Headers {
  if (++count.parts > MAX_PARTS || depth > MAX_NESTED) throw refuse("it has too many parts");
  const end = lines.indexOf("");
  if (end < 0) throw refuse("its headers don't end with an empty line");
  const headers = headersOf(lines.slice(0, end));
  const body = lines.slice(end + 1);
  const type = headers.get("content-type") ?? "";
  if (type && !/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+\s*(;|$)/.test(type))
    throw refuse("the type of one of its parts can't be read");
  // A comment inside it hides a parameter from some programs.
  if (/\(/.test(type.replace(/"(?:[^"\\]|\\.)*"/g, ""))) throw refuse("the type of one of its parts can't be read");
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
      checkPart(
        body.slice(marks[index]! + 1, marks[index + 1]),
        count,
        depth + 1,
        /^multipart\/alternative/i.test(type),
      );
    return headers;
  }
  if (encoding === "base64") {
    const text = body.join("").trimEnd();
    if (text && !strictBase64(text)) throw refuse("one of its files isn't written in clean base64");
  } else if (!/^(7bit|8bit|quoted-printable)$/.test(encoding))
    throw refuse("one of its parts is encoded in an unknown way");
  else if (encoding === "quoted-printable" && body.some((line) => /=(?![0-9A-Fa-f]{2}|$)/.test(line)))
    throw refuse("one of its parts isn't written in clean quoted-printable");
  const kind = type.split(";")[0]!.trim().toLowerCase() || "text/plain";
  const invite = /^(text\/calendar|application\/ics)$/.test(kind);
  const attached = /^attachment\s*(;|$)/i.test(headers.get("content-disposition") ?? "") && !invite;
  // A file's own alphabet is for who opens it; the ones of what is read are the ones every program has.
  const charset = kind.startsWith("text/") ? charsetOf(type) : "utf-8";
  if (kind.startsWith("text/") && !attached && !CHARSETS.test(charset))
    throw refuse("one of its parts is in an alphabet few programs read");
  const other = invite
    ? "invite"
    : kind === "text/x-amp-html" || (version && !/^text\/(plain|html)$/.test(kind))
      ? "version"
      : null;
  if (other) {
    const readable = invite || (kind.startsWith("text/") && !attached);
    count.others.push({ kind: other, type: kind, text: readable ? textOfPart(body, encoding, charset) : null });
  }
  return headers;
}

/** The e-mail's own headers and its other versions, when it is one every program reads alike; throws what is wrong with it. */
function canonical(bytes: Buffer): { headers: Headers; others: Mail["others"] } {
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
  const count: Found = { parts: 0, others: [] };
  const headers = checkPart(lines, count, 0);
  return { headers, others: count.others };
}

// ---------- who it goes to ----------

/**
 * What ordinary addresses are written with. The rules allow more ("=", "?", "!", "|"…), and some of it is a code to some programs
 * ("=?utf-8?B?…?=" may hold another address): one with any of that is never shown as a clean address.
 */
const ATOM = "[\\p{L}0-9_%+'-]+";
const ADDRESS = `${ATOM}(?:\\.${ATOM})*@[\\p{L}0-9-]+(?:\\.[\\p{L}0-9-]+)+`;
const ALONE = new RegExp(`^(${ADDRESS})$`, "u");
/** "Ana Souza" <ana@x>, or the same without the quotes. A comment or anything else beside them is none of these. */
const NAMED = new RegExp(`^(?:"([^"\\\\]*)"|([\\p{L}\\p{N}][\\p{L}\\p{N} .'_-]*))?\\s*<(${ADDRESS})>$`, "u");
const CODED_WORD = /^=\?([\w-]+)\?[BbQq]\?[!->@-~]*\?=$/;
const PLAIN_WORD = /^[\p{L}\p{N}.'_-]+$/u;
export const CODE_MARK = /=\?|\?=/;
/** An "@" as links write it: "ana%40x.com" is another address to who decodes it. */
export const CODED_AT = /%40/i;

/** A name with coded words in it, as libraries write one with an accent, alone or beside plain words; null when it isn't one. */
function codedName(text: string): string | null {
  const words = text.trim().split(/\s+/);
  const known = words.every((word) => {
    const coded = CODED_WORD.exec(word);
    return coded ? CHARSETS.test(coded[1]!) : PLAIN_WORD.test(word);
  });
  return known && CODE_MARK.test(text) && !hidesControl(text) ? decodeWords(text) : null;
}

/**
 * The pieces of a recipient list, in order: every one of them, whatever it is. In a whole e-mail (`inMail`), an address written in
 * code is refused: what it stands for is up to who reads it.
 */
export function recipientsIn(value: string, inMail = false): Recipient[] {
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
    if (text.length <= 1_000 && !CODED_AT.test(text)) {
      const alone = ALONE.exec(text);
      if (alone) return [{ address: alone[1]!, name: "" }];
      const at = text.endsWith(">") ? text.lastIndexOf("<") : -1;
      const coded = at > 0 && ALONE.test(text.slice(at + 1, -1)) ? codedName(text.slice(0, at)) : null;
      const named = coded === null ? NAMED.exec(text) : null;
      const name = (coded ?? named?.[1] ?? named?.[2] ?? "").replace(/ +/g, " ").trim();
      // A name too long to show, or that says an address or a code of its own, isn't one that can be shown clean. In an e-mail the
      // list is parted before a name is decoded, so a comma in one parts nothing.
      const odd = inMail ? /[<>"@;\p{Cc}\p{Zl}\p{Zp}]/u : /[<>"@,;\p{Cc}\p{Zl}\p{Zp}]/u;
      // A wide "＠" is one too.
      const said = name.normalize("NFKC");
      const clean = name.length <= 80 && !CODE_MARK.test(said) && !(coded !== null && odd.test(said));
      const address = coded === null ? named?.[3] : text.slice(at + 1, -1);
      if (address && clean) return [{ address, name }];
    }
    if (inMail && CODE_MARK.test(/<([^<>]*)>$/.exec(text)?.[1] ?? text))
      throw refuse("one of its addresses is written in code");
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
  const { headers, others } = canonical(bytes);
  const people: Mail["people"] = {};
  if ([...PEOPLE_HEADERS, "subject"].some((name) => hidesControl(headers.get(name) ?? "")))
    throw refuse("one of its header lines has a character that means nothing there");
  for (const name of PEOPLE_HEADERS) {
    const value = headers.get(name);
    if (value) people[name] = recipientsIn(value, true);
  }
  // A message inside this one is a part of it, listed as the others are.
  const mail = await PostalMime.parse(bytes, {
    forceRfc822Attachments: true,
    maxPartCount: MAX_PARTS * 2,
    maxNestingDepth: MAX_NESTED * 2,
  }).catch(() => {
    throw refuse("it can't be read");
  });
  let beyond = false;
  const said = others.map((one) => {
    if (one.text === null || !/html/.test(one.type)) return { ...one, text: one.text?.trim() ?? null };
    const words = wordsOf(one.text);
    beyond ||= words.beyond;
    return { ...one, text: words.html };
  });
  const formatted = mail.html === undefined ? { html: null, beyond: false } : wordsOf(mail.html);
  return {
    people,
    subject: mail.subject ?? "",
    text: mail.text === undefined ? null : mail.text.trim(),
    html: formatted.html,
    beyond: beyond || formatted.beyond,
    others: said,
    files: mail.attachments
      // What is shown by its words is no file, unless it has a name.
      .filter(({ filename, mimeType }) => filename || !said.some((one) => one.text !== null && one.type === mimeType))
      .map(({ filename, mimeType, content }) => ({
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
/** "image/png": what the file beside it is, in a field that also names a whole e-mail. */
const FILE_TYPE =
  /^(application|audio|font|image|message|model|multipart|text|video)\/[\w.+-]{1,100}(\s*;\s*[\w.-]{1,50}=("[^"]{0,100}"|[^\s;"]{1,100})){0,5}$/i;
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
  if (/^mime$/i.test(key) && FILE_TYPE.test(value.trim())) return null;
  if (forMail && (mailTool || looksLikeMail(value.trimStart().slice(0, MAX_HEADERS))))
    throw refuse("it isn't an e-mail in base64");
  return null;
}

/** Whether the two versions say the same words: then the formatted one needs no showing of its own. */
export const sameWords = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

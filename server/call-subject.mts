// What an approval card shows of one call (DESIGN.md, 2026-12-21 "Acesso fino"), made from the gateway's own copy of the
// arguments, never from the bot's words: to whom, how much, when and from where in plain words, the rest under "details" with
// secrets masked. And what a limited "Always" covers: this tool, these destinations and everything else as it was, up to an
// amount; only the words of a message and its dates may differ.
import { callHash } from "./call-approvals.mts";
import { CAPS, tooBig } from "./call-caps.mts";
import {
  CODE_MARK,
  CODED_AT,
  mailIn,
  PEOPLE_HEADERS,
  readMail,
  recipientsIn,
  sameWords,
  type Mail,
  type PeopleHeader,
  type Recipient,
} from "./call-mail.mts";
import type {
  CallChange,
  CallField,
  CallLimit,
  CallSubject,
  CallValue,
  CallWarning,
  FieldKind,
} from "../shared/call-approvals.mts";
import type { ToolMark } from "../shared/tool-access.mts";

const SECRET_KEY =
  /pass(word|wd)?$|secret|token|api[-_]?key|authorization|cookie|credential|cvv|cvc|\bpin\b|private[-_]?key|senha/i;
/** Values a rule may be made of. */
const MAX_ROWS = 100;
/** Characters of a value that is only told of where it isn't the thing to read (an e-mail's code, what is whole above). */
const MAX_VALUE = 400;
const MAX_FIELDS = 30;
/** Recipients of a call, and characters of one: all of them are on the card, or the call isn't put up. */
const MAX_TO = 200;
const MAX_PERSON = 800;
/** Characters of the long values of a call that its card has, whole: past it the end of the longest is left out, and that is said. */
export const MAX_SHOWN = 100_000;
/** Characters of one value's path on the card. */
const MAX_PATH = 200;
/** Whole e-mails read in one call. */
const MAX_MAILS = 5;
/** Values whose change is told one by one, by their hash; the rest have one for all of them. */
const MAX_PRINTS = 200;

/**
 * Characters that show nothing or turn the text around: controls, direction marks, joiners, fillers and tags. Not the ones that
 * draw an emoji (its variation selector, and the joiner between two of them).
 */
const UNSEEN =
  // oxlint-disable-next-line no-control-regex -- control characters are exactly what is taken out
  /[\u0000-\u001f\u007f-\u009f\u2800\ufff9-\ufffb]|(?![\ufe0e\ufe0f])(?!(?<=\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?)\u200d(?=\p{Extended_Pictographic}))\p{Default_Ignorable_Code_Point}/gu;

/** Text that can't pose as more of the card: what can't be seen is marked, and there are no line breaks. */
export const plain = (value: string) => value.replace(/\r\n?|\n|\u2028|\u2029/g, " ⏎ ").replace(UNSEEN, "�");

/** Whether a text has characters nobody can see (line breaks and tabs aside). */
export const hidden = (value: string) => value.replace(/[\r\n\t\u2028\u2029]/g, "").search(UNSEEN) >= 0;

const LATIN = /\p{Script=Latin}/u;
/** Alphabets with letters drawn like Latin ones. */
const ALIKE =
  /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Coptic}\p{Script=Lisu}]/u;

/**
 * Whether a recipient may be drawn like another one: a word of two alphabets, an address whose site isn't in plain letters, or
 * letters that are a styled copy of others (fullwidth, mathematical).
 */
export function lookalike(value: string): boolean {
  if (value.split(/[^\p{L}\p{N}]+/u).some((word) => LATIN.test(word) && ALIKE.test(word))) return true;
  for (const [, site] of value.matchAll(/@([^\s@<>(),;]+)/gu))
    if (/[^\x20-\x7e]/.test(site!) || /(^|\.)xn--/i.test(site!)) return true;
  return /\S@\S/.test(value) && value.normalize("NFKC") !== value.normalize("NFC");
}

const size = (chars: number) =>
  chars >= 1_000_000 ? `${(chars / 1_000_000).toFixed(1)} MB` : `${Math.ceil(chars / 1000)} KB`;

export type Flat = { path: string; key: string; value: unknown };

/** A name as a part of a path: one that could be read as two ("a.b") is written so that it can't. */
const pathTo = (path: string, name: string) =>
  /^[^.[\]"›…()]+$/u.test(name) ? (path ? `${path}.${name}` : name) : `${path}[${JSON.stringify(name)}]`;

/** Every leaf of the arguments, by its path ("message.to[0]"), up to one more than `limit`: past it there is no use in going on. */
export function flatten(
  value: unknown,
  limit: number = CAPS.values,
  path = "",
  key = "",
  out: Flat[] = [],
  depth = 0,
): Flat[] {
  if (out.length > limit) return out;
  if (depth <= CAPS.depth && value !== null && typeof value === "object") {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length && out.length <= limit; index++)
        flatten(value[index], limit, `${path}[${index}]`, key, out, depth + 1);
      if (value.length) return out;
    } else {
      const names = Object.keys(value);
      for (const name of names) {
        if (out.length > limit) break;
        flatten((value as Record<string, unknown>)[name], limit, pathTo(path, name), name, out, depth + 1);
      }
      if (names.length) return out;
    }
  }
  out.push({ path: path || "(input)", key, value });
  return out;
}

const textOf = (value: unknown) => (typeof value === "string" ? value : (JSON.stringify(value) ?? ""));

/** The start of a text, with its size when that isn't all. It ends between two words, so half a secret is never taken for words. */
function cutAt(value: string, max: number): string {
  if (value.length <= max) return plain(value);
  const head = value.slice(0, max);
  const space = head.search(/\s\S*$/);
  return `${plain(space >= 0 && space > max - 200 ? head.slice(0, space) : head)}… (${size(value.length)})`;
}

/** One value as it is in the call, or its mask. */
const writtenIn = (flat: Flat) =>
  SECRET_KEY.test(flat.key) && flat.value !== "" && flat.value !== null ? "••••••" : textOf(flat.value);

type Line = { value: string; cut?: true };
/**
 * Writes values on the card, all of them whole while they fit in `MAX_SHOWN`: the shortest first, so one that is too long takes the
 * room of no other. Returns whether the end of any was left out; that one says so too.
 */
function fit(rows: readonly { row: Line; text: string }[]): boolean {
  let room = MAX_SHOWN;
  let cut = false;
  for (const { row, text } of rows.toSorted((a, b) => a.text.length - b.text.length)) {
    row.value = cutAt(text, room);
    if (text.length > room) row.cut = cut = true;
    room = Math.max(0, room - text.length);
  }
  return cut;
}

// ---------- what a value is ----------

/** An amount's currency symbol, at its start. */
const SYMBOL = /^\s*(R\$|US\$|\$|€|£)\s*/;
const SYMBOLS: Record<string, string> = { R$: "BRL", US$: "USD", "€": "EUR", "£": "GBP" };
const DOLLARS = /^(\$|[A-Z]{2}D)$/;
const DATE = /^(\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4})$/;

/** A key as it is compared: "due_date", "dueDate" and "Due-Date" are one. */
const norm = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");

const TO = new Set(
  "to cc bcc recipient recipients payee beneficiary destinatario destinatarios para destination destinationaccount toaccount accountto pixkey chavepix chave iban phone phonenumber email emailaddress channel channelid chatid userid recipientid favorecido attendees webhook webhookurl cpfcnpj sharewith".split(
    " ",
  ),
);
const TO_PART = /recipient|payee|beneficiar|favorecid|destinat|attendee/;
const AMOUNT = new Set(
  "amount value valor total price amountcents valuecents totalcents valorcentavos amountincents".split(" "),
);
const CURRENCY = new Set("currency currencycode moeda".split(" "));
const WHEN = new Set(
  "date duedate due vencimento datavencimento scheduledat sendat scheduledfor scheduledate when startsat startdate starttime time paymentdate datapagamento".split(
    " ",
  ),
);
const FROM = new Set(
  "from account accountid sourceaccount fromaccount conta contaorigem sender source payfrom debitaccount".split(" "),
);
const CODE = new Set(
  "barcode boleto codigo codigodebarras linhadigitavel digitableline pixcopiaecola qrcode emv".split(" "),
);
/** Of those, the ones that are the title of what is sent, and one line. */
const TITLES = new Set(["subject", "title", "reference"]);
/** Copies of a message: more of them is never one contradicting another. */
const COPIES = new Set(["cc", "bcc"]);
/** What may differ from one use of an "Always" to the next: a message's words. Its dates too. */
const FREE = new Set(
  "subject body text html message content description memo note notes title reference comment snippet".split(" "),
);

function kindOfKey(flat: Flat, marks: readonly ToolMark[]): FieldKind | null {
  const key = norm(flat.key);
  if (TO.has(key) || TO_PART.test(key)) return "to";
  // A destination inside an object named for one ("payee.name", "destination.number").
  if (TO_PART.test(norm(flat.path.split(/[.[]/)[0] ?? ""))) return "to";
  // "value" is an amount only where money moves.
  if (AMOUNT.has(key) && (key !== "value" || marks.includes("pays"))) return "amount";
  // "data" is a date in Portuguese and a payload in English: only a date is taken for one.
  if (WHEN.has(key) || (key === "data" && typeof flat.value === "string" && DATE.test(flat.value.trim())))
    return "when";
  if (FROM.has(key)) return "from";
  if (CODE.has(key) || (key === "code" && marks.includes("pays"))) return "code";
  return null;
}

/** What names the recipient this value is of: its key, or the object named for one it is in; null for a copy. */
function recipientGroup(flat: Flat): string | null {
  const key = norm(flat.key);
  if (COPIES.has(key)) return null;
  const root = norm(flat.path.split(/[.[]/)[0] ?? "");
  return TO_PART.test(root) || TO.has(root) ? root : key;
}

/** Whether a value is part of a recipient, an account or a code: its words are never free to change. */
const partOfPlace = (flat: Flat) =>
  flat.path
    .split(/[.[]/)
    .slice(0, -1)
    .map(norm)
    .some((part) => TO.has(part) || TO_PART.test(part) || FROM.has(part) || CODE.has(part));

/**
 * The amount a value says, or null. Where the text could be read two ways ("1.240"), the larger one: a limit is never passed by
 * how a number was written.
 */
export function parseAmount(value: unknown, key = ""): number | null {
  let amount: number | null = null;
  if (typeof value === "number") amount = value;
  else if (typeof value === "string") {
    const text = value.replace(SYMBOL, "").trim();
    if (/^\d+(\.\d{1,2})?$/.test(text)) amount = Number(text);
    else if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(text)) amount = Number(text.replaceAll(".", "").replace(",", "."));
    else if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(text)) amount = Number(text.replaceAll(",", ""));
    else if (/^\d+,\d{1,2}$/.test(text)) amount = Number(text.replace(",", "."));
  }
  if (amount === null || !Number.isFinite(amount) || amount < 0) return null;
  return /cents|centavos/.test(norm(key)) ? amount / 100 : amount;
}

/** Every currency a call names in a value of its own. One nobody can name ("reais") is kept as it is written. */
function currenciesIn(flats: readonly Flat[]): ReadonlySet<string> {
  const codes = new Set<string>();
  for (const one of flats)
    if (CURRENCY.has(norm(one.key)) && one.value !== null && one.value !== "") {
      const text = plain(textOf(one.value)).trim().toUpperCase();
      codes.add(SYMBOLS[text] ?? text.slice(0, 20));
    }
  return codes;
}

/**
 * The currencies an amount is in, by its own symbol and the ones the call names (`currenciesIn`, once a call): one, none, or some
 * that contradict each other. "$" alone is kept as it is, so it is never taken for another.
 */
function currencyOf(named: ReadonlySet<string>, amount: Flat): { codes: string[]; code?: string } {
  const codes = new Set(named);
  const symbol = typeof amount.value === "string" ? SYMBOL.exec(amount.value)?.[1] : undefined;
  // A "$" beside a named currency only repeats it, when that is one written so.
  if (symbol && symbol !== "$") codes.add(SYMBOLS[symbol]!);
  else if (symbol && ![...codes].some((code) => DOLLARS.test(code))) codes.add("$");
  if (!codes.size && norm(amount.key).startsWith("valor")) codes.add("BRL");
  const list = [...codes];
  return { codes: list, ...(list.length === 1 ? { code: list[0] } : {}) };
}

/** Whether a YYYY-MM-DD is a day there is: "2026-13-45" and "2026-02-30" are only text. */
function realDate(date: string): boolean {
  const at = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(date);
}

/** Whether a text says a day, or a moment of one, and nothing else. */
function isDate(value: string): boolean {
  const text = value.trim();
  const local = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (local) return realDate(`${local[3]}-${local[2]}-${local[1]}`) || realDate(`${local[3]}-${local[1]}-${local[2]}`);
  const day = /^(\d{4}-\d{2}-\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(
    text,
  )?.[1];
  return day !== undefined && realDate(day);
}

function valueOf(flat: Flat, kind: FieldKind | "other", named: ReadonlySet<string>): CallValue {
  const value = writtenIn(flat);
  if (kind === "amount") {
    const amount = parseAmount(flat.value, flat.key);
    const { codes, code } = currencyOf(named, flat);
    // Two currencies: the amount stays as written, and the card says which two.
    return amount === null || codes.length > 1 ? { value } : { value, amount, ...(code ? { currency: code } : {}) };
  }
  if (kind === "when" && typeof flat.value === "string") {
    const date = /^(\d{4}-\d{2}-\d{2})$/.exec(flat.value.trim())?.[1];
    return date && realDate(date) ? { value, date } : { value };
  }
  return { value };
}

/** A call as it is read once: its values, what the card says of them first, and what must be said about them. */
type Read = {
  flats: Flat[];
  fields: CallField[];
  warnings: CallWarning[];
  /** The whole e-mails in it: what they hold is said, and the code itself goes last and closed. */
  code: { path: string; value: string }[];
  /** Every other argument, by its path. */
  details: ToolSubject["details"];
};
type Mails = ReadonlyMap<string, Mail>;

/** Whether the tool is one that writes messages, by its name or its app's: then what should be an e-mail must be one. */
const isMailTool = ({ appId, tool, marks }: { appId: string; tool: string; marks: readonly ToolMark[] }) =>
  marks.includes("sends") || /mail|message|draft/i.test(`${appId} ${tool}`);

/** Every whole e-mail among the arguments, by its path; throws for one that isn't in the only form that is taken. */
async function mailsIn(flats: readonly Flat[], mailTool: boolean): Promise<Mails> {
  const found = new Map<string, Mail>();
  for (const flat of flats) {
    const bytes = typeof flat.value === "string" && flat.value ? mailIn(flat.key, flat.value, mailTool) : null;
    if (!bytes) continue;
    if (found.size >= MAX_MAILS) throw tooBig(`it has more than ${MAX_MAILS} whole e-mails`);
    found.set(flat.path, await readMail(bytes));
  }
  return found;
}

/** An address first and whole, then the name that goes with it: a name that looks like an address never stands for it. */
const addressText = ({ address, name }: { address: string; name: string }) =>
  `${plain(address)}${name ? ` (${plain(name)})` : ""}`;

const bytesText = (count: number) => (count < 1000 ? `${count} B` : size(count));

/** What the headers of an e-mail are on the card: who gets it, and who it says it is from. */
const HEADER_KIND: Record<PeopleHeader, FieldKind> = {
  to: "to",
  cc: "to",
  bcc: "to",
  "apparently-to": "to",
  from: "from",
  sender: "from",
  "reply-to": "from",
  "mail-followup-to": "from",
  "disposition-notification-to": "from",
};
const ORDER: FieldKind[] = "to amount when subject text formatted version invite file from code".split(
  " ",
) as FieldKind[];

/** The call's values in plain words, recipients first, and what about them must be said. */
function read(flats: Flat[], marks: readonly ToolMark[], mails: Mails): Read {
  const currencies = currenciesIn(flats);
  const fields: CallField[] = [];
  const warnings: CallWarning[] = [];
  const code: Read["code"] = [];
  const unknown: string[] = [];
  let recipients = 0;
  /** What names each recipient that isn't a copy: two that aren't one thing may not agree. */
  const named = new Map<string, Set<string>>();
  /** The argument being read, and the one each value came from. */
  let reading = "";
  const owner = new Map<CallField, string>();
  const person = (kind: FieldKind, path: string, written: string, value = plain(written)) => {
    // Nothing of who a call goes to is ever left out: what a card can't show whole isn't put up at all.
    if (kind === "to" && ++recipients > MAX_TO) throw tooBig(`it goes to more than ${MAX_TO} recipients`);
    if (written.length > MAX_PERSON) throw tooBig("one of its recipients is too long");
    const field = { kind, path, value };
    fields.push(field);
    owner.set(field, reading);
    if (lookalike(written)) add(warnings, "lookalike", value.length > 120 ? `${value.slice(0, 120)}…` : value);
  };
  const people = (kind: FieldKind, path: string, list: readonly Recipient[]) =>
    list.forEach((one, index) => {
      const at = index ? `${path}[${index}]` : path;
      if ("address" in one) return person(kind, at, one.address, addressText(one));
      person(kind, at, one.raw);
      add(warnings, "recipients-raw");
    });
  /** What each value but a recipient says, to be written once all are known (`fit`). */
  const texts = new Map<CallField, string>();
  /** What is said nowhere else, so it is never left out for lack of room. */
  const only = new Set<CallField>();
  const put = (field: CallField) => {
    fields.push(field);
    texts.set(field, field.value);
    owner.set(field, reading);
    return field;
  };
  const words = (kind: FieldKind, path: string, value: string) => {
    if (value.trim()) return put({ kind, path, value });
  };
  const inMail = (kind: FieldKind, path: string, value: string) => {
    const field = words(kind, path, value);
    if (field) only.add(field);
  };
  const pathOf = (flat: Flat) => {
    const path = plain(flat.path);
    if (path.length <= MAX_PATH) return path;
    add(warnings, "cut");
    return `${path.slice(0, MAX_PATH)}…`;
  };
  for (const flat of flats) {
    if (hidden(flat.key) || (typeof flat.value === "string" && hidden(flat.value))) add(warnings, "invisible");
    reading = flat.path;
    const path = pathOf(flat);
    const mail = mails.get(flat.path);
    if (mail) {
      code.push({ path, value: cutAt(flat.value as string, MAX_VALUE) });
      for (const header of PEOPLE_HEADERS) people(HEADER_KIND[header], header, mail.people[header] ?? []);
      const names = Object.values(mail.people).flatMap((list) =>
        list.map((one) => ("raw" in one ? one.raw : one.name)),
      );
      const others = mail.others.map((one) => one.text);
      if ([mail.subject, mail.text, mail.html, ...others, ...names].some((text) => hidden(text ?? "")))
        add(warnings, "invisible");
      const two = mail.html !== null && !(mail.html && mail.text !== null && sameWords(mail.html, mail.text));
      inMail("subject", `${path} › subject`, mail.subject);
      inMail("text", `${path} › text`, mail.text ?? "");
      if (two) inMail("formatted", `${path} › formatted`, mail.html || "—");
      mail.others.forEach((one, index) => {
        inMail(one.kind, `${path} › ${one.kind} ${index + 1}`, one.text || `(${one.type})`);
        add(warnings, `mail-${one.kind}`);
      });
      mail.files.forEach((file, index) =>
        inMail(
          "file",
          `${path} › file ${index + 1}`,
          `${file.name || "?"} (${file.type.slice(0, 80)}, ${bytesText(file.bytes)})`,
        ),
      );
      if (mail.beyond) add(warnings, "mail-beyond-text");
      if (two) add(warnings, mail.text ? "mail-two-versions" : "mail-formatted");
      continue;
    }
    if (flat.value === null || flat.value === "" || CURRENCY.has(norm(flat.key))) continue;
    const kind = kindOfKey(flat, marks);
    if (norm(flat.key) === "userid" && flat.value === "me") continue; // "The account that calls", in Google's words
    if (!kind) {
      if (!FREE.has(norm(flat.key)) || typeof flat.value === "object") unknown.push(path);
      else {
        words(TITLES.has(norm(flat.key)) ? "subject" : "text", path, textOf(flat.value));
        if (!LONG.has(norm(flat.key)) && CODE_MARK.test(textOf(flat.value))) add(warnings, "coded");
      }
      continue;
    }
    if (typeof flat.value === "boolean" || typeof flat.value === "object") {
      unknown.push(path);
      continue;
    }
    if (kind !== "to") {
      put({ kind, path, ...valueOf(flat, kind, currencies) });
      if (kind === "from" && CODE_MARK.test(textOf(flat.value))) add(warnings, "coded");
      continue;
    }
    const written = textOf(flat.value);
    const group = recipientGroup(flat);
    if (group) named.set(group, (named.get(group) ?? new Set()).add(norm(written)));
    // A list of addresses is read piece by piece; a name, a phone or a key is itself, unless it is written in code.
    if (typeof flat.value === "string" && written.includes("@")) people("to", path, recipientsIn(written));
    else {
      person("to", path, written);
      if (CODE_MARK.test(written) || CODED_AT.test(written)) add(warnings, "recipients-raw");
    }
  }
  const said = [...named.values()];
  if (said.length > 1 && new Set(said.map((one) => [...one].toSorted().join("\n"))).size > 1)
    add(warnings, "recipients-differ");
  for (const amount of flats.filter((flat) => kindOfKey(flat, marks) === "amount")) {
    const { codes } = currencyOf(currencies, amount);
    if (codes.length > 1) add(warnings, "currencies", ...codes);
  }
  if (unknown.length) add(warnings, "unknown", ...unknown);
  const sorted = fields.toSorted((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const everyone = sorted.filter((field) => field.kind === "to");
  const rest = sorted.filter((field) => field.kind !== "to");
  let others = 0;
  const kept = rest.filter((field) => only.has(field) || field.kind === "from" || ++others <= MAX_FIELDS);
  if (kept.length < rest.length || flats.length > MAX_ROWS) add(warnings, "more-values");
  const above = new Set([...everyone, ...kept].map((field) => owner.get(field)));
  // The people an e-mail says it is from are whole already.
  const rows = kept.flatMap((row) => (texts.has(row) ? [{ row: row as Line, text: texts.get(row)! }] : []));
  const details = flats.flatMap((flat) => {
    // The whole e-mails' code goes apart.
    if (mails.has(flat.path)) return [];
    const path = pathOf(flat);
    const text = writtenIn(flat);
    const row: ToolSubject["details"][number] = { path, value: cutAt(text, MAX_VALUE) };
    // What is above is whole there; anything else is whole here.
    if (text.length > MAX_VALUE && above.has(flat.path)) row.above = true;
    else if (text.length > MAX_VALUE) rows.push({ row: row as Line, text });
    return [row];
  });
  if (fit(rows)) add(warnings, "cut");
  return { flats, fields: [...everyone, ...kept], warnings, code, details };
}

const MAX_SAID = 5;
/** One warning of each kind, with what it is about: the first few, and a sign that there are more. */
function add(warnings: CallWarning[], kind: CallWarning["kind"], ...values: string[]) {
  const had = warnings.find((one) => one.kind === kind);
  const all = [...new Set([...(had?.values ?? []), ...values])].filter((one) => one !== "…");
  const more = all.length > MAX_SAID || had?.values?.includes("…");
  const said = all.length ? { values: [...all.slice(0, MAX_SAID), ...(more ? ["…"] : [])] } : {};
  if (had) Object.assign(had, said);
  else warnings.push({ kind, ...said });
}

// ---------- what "Always" covers ----------

/** The arguments of a call as a rule keeps them: hashes, so no value (a secret among them) is written down. */
export type AlwaysSpec = {
  appId: string;
  tool: string;
  toolTitle: string;
  recipient: string;
  others: number;
  /** Every argument that must be exactly as it was, by path. */
  fixed: Record<string, string>;
  /** The paths whose words may differ. */
  free: string[];
  /** Of those, the ones that are a date, and may only be another one. */
  dates?: string[];
  max: { path: string; amount: number; currency?: string } | null;
};

/** The next "round" number at or above: 1, 2 or 5 times a power of ten. 1240 gives 2000. */
export function roundUp(amount: number): number {
  if (amount <= 0) return 0;
  const base = 10 ** Math.floor(Math.log10(amount));
  return [1, 2, 5, 10].map((step) => step * base).find((one) => one >= amount)!;
}

/**
 * What "Always" would cover for this call, or null when it can't be limited: it deletes, it says no recipient, the destination is
 * a code or inside a whole e-mail (nothing here can tell a new one goes to the same place), it pays an amount that can't be read,
 * or there is something in it the person was only warned about (a value nobody recognises, two that contradict each other).
 */
export function alwaysSpec(
  input: unknown,
  base: { appId: string; tool: string; toolTitle: string; marks: readonly ToolMark[] },
): AlwaysSpec | null {
  const flats = flatten(input);
  return specOf(read(flats, base.marks, new Map()), base);
}
function specOf(
  { flats, fields, warnings, code }: Read,
  base: { appId: string; tool: string; toolTitle: string; marks: readonly ToolMark[] },
): AlwaysSpec | null {
  if (base.marks.includes("deletes") || code.length || warnings.length) return null;
  if (flats.length > MAX_ROWS || fields.some((field) => field.kind === "code")) return null;
  const to = fields.filter((field) => field.kind === "to");
  if (!to.length) return null;
  const amounts = fields.filter((field) => field.kind === "amount");
  if (amounts.length > 1 || amounts.some((field) => field.amount === undefined)) return null;
  const amount = amounts[0];
  if (base.marks.includes("pays") && !amount) return null;
  const fixed: Record<string, string> = {};
  const free: string[] = [];
  const dates: string[] = [];
  let max: AlwaysSpec["max"] = null;
  for (const flat of flats) {
    const kind = kindOfKey(flat, base.marks);
    if (kind === "amount" && amount) {
      max = {
        path: flat.path,
        amount: roundUp(amount.amount!),
        ...(amount.currency ? { currency: amount.currency } : {}),
      };
      continue;
    }
    const text = typeof flat.value === "string" && !partOfPlace(flat) ? flat.value : null;
    if (text !== null && kind === "when" && isDate(text)) {
      free.push(flat.path);
      dates.push(flat.path);
    } else if (text !== null && kind === null && FREE.has(norm(flat.key)) && mayBreak(flat.key, text))
      free.push(flat.path);
    else fixed[flat.path] = callHash(flat.value);
  }
  return {
    appId: base.appId,
    tool: base.tool,
    toolTitle: base.toolTitle,
    recipient: to[0]!.value,
    others: to.length - 1,
    fixed,
    free,
    ...(dates.length ? { dates } : {}),
    max,
  };
}

/**
 * The words that are a text of their own. A line break in any other ("subject", "title") may become a header of what is sent, and a
 * coded word ("=?utf-8?q?…?=") may hold one.
 */
const LONG = new Set("body text html message content description memo note notes comment snippet".split(" "));
const mayBreak = (key: string, value: string) =>
  LONG.has(norm(key)) || !(/[\r\n\v\f\u0085\u2028\u2029]/.test(value) || CODE_MARK.test(value));

/**
 * Whether a call is within what a rule covers: the same arguments but for the words, and no more than its amount, in the same
 * currency. Words with something nobody can see in them are asked about.
 */
export function covers(spec: AlwaysSpec, input: unknown): boolean {
  // A rule is made of no more values than a card shows: a call with more isn't one of its.
  const flats = flatten(input, MAX_ROWS);
  if (flats.length > MAX_ROWS) return false;
  const currencies = currenciesIn(flats);
  const seen = new Set<string>();
  for (const flat of flats) {
    seen.add(flat.path);
    if (spec.max && flat.path === spec.max.path) {
      const amount = parseAmount(flat.value, flat.key);
      if (amount === null || amount > spec.max.amount) return false;
      const { codes, code } = currencyOf(currencies, flat);
      if (codes.length > 1 || code !== spec.max.currency) return false;
    } else if (spec.free.includes(flat.path)) {
      if (typeof flat.value !== "string" || hidden(flat.value) || !mayBreak(flat.key, flat.value)) return false;
      if (spec.dates?.includes(flat.path) && !isDate(flat.value)) return false;
    } else if (!Object.hasOwn(spec.fixed, flat.path) || spec.fixed[flat.path] !== callHash(flat.value)) return false;
  }
  // Leaving one out changes what the call does too (a default account).
  return Object.keys(spec.fixed).every((path) => seen.has(path)) && (!spec.max || seen.has(spec.max.path));
}

export const limitOf = (spec: AlwaysSpec): CallLimit => ({
  recipient: spec.recipient,
  others: spec.others,
  max: spec.max ? { amount: spec.max.amount, ...(spec.max.currency ? { currency: spec.max.currency } : {}) } : null,
});

// ---------- the card ----------

export type ToolSubject = Extract<CallSubject, { kind: "tool" }>;

const sideOf = (subject: ToolSubject, path: string): CallValue | null => {
  const field = subject.fields.find((one) => one.path === path);
  if (field) {
    const { kind: _kind, path: _path, ...value } = field;
    return value;
  }
  const row = subject.details.find((one) => one.path === path);
  return row ? { value: row.value } : null;
};

const print = (value: unknown) => callHash(value).slice(0, 16);
/** A short hash of each value, by its path: what tells that one changed where the card can't show it. Never sent to the page. */
function printsOf(flats: readonly Flat[]): Record<string, string> {
  const prints = Object.fromEntries(
    flats.slice(0, MAX_PRINTS).map((flat) => [plain(flat.path).slice(0, 120), print(flat.value)]),
  );
  if (flats.length > MAX_PRINTS) prints["…"] = print(flats.slice(MAX_PRINTS).map(({ path, value }) => [path, value]));
  return prints;
}

/** Two long texts from where they first differ, so the change is what is seen. */
function around(before: string, after: string): [string, string] {
  let at = 0;
  while (at < before.length && before[at] === after[at]) at++;
  const from = Math.max(0, at - 40);
  const part = (text: string) =>
    `${from ? "…" : ""}${text.slice(from, from + 160)}${text.length > from + 160 ? "…" : ""}`;
  return before.length > 200 || after.length > 200 ? [part(before), part(after)] : [before, after];
}

/**
 * What is different from the request before, value by value. A value that changed where the card can't show it (past what fits, or
 * behind a mask) is there too, marked `unseen`; `more` counts the ones left out.
 */
export function changes(
  { subject: before, prints: had = {} }: { subject: ToolSubject; prints?: Record<string, string> },
  { subject: after, prints: has = {} }: { subject: ToolSubject; prints?: Record<string, string> },
): { list: CallChange[]; more: number } {
  const paths = new Set([...before.details, ...after.details].map((row) => row.path));
  for (const field of [...before.fields, ...after.fields]) paths.add(field.path);
  const out: CallChange[] = [];
  for (const path of paths) {
    const one = sideOf(before, path);
    const two = sideOf(after, path);
    if (one?.value === two?.value) continue;
    const kind =
      after.fields.find((field) => field.path === path)?.kind ??
      before.fields.find((field) => field.path === path)?.kind ??
      "other";
    const [was, is] = one && two ? around(one.value, two.value) : ["", ""];
    out.push({
      kind,
      path,
      before: one && two ? { ...one, value: was } : one,
      after: one && two ? { ...two, value: is } : two,
    });
  }
  // A list's own path is told by any of its people's ("to" by "to[2]").
  const told = new Set(out.flatMap((change) => [change.path, change.path.replace(/\[\d+\]$/, "")]));
  for (const path of new Set([...Object.keys(had), ...Object.keys(has)]))
    if (had[path] !== has[path] && !told.has(path))
      out.push({ kind: "other", path, before: sideOf(before, path), after: sideOf(after, path), unseen: true });
  const order = [
    "amount",
    "to",
    "when",
    "from",
    "code",
    "subject",
    "text",
    "formatted",
    "version",
    "invite",
    "file",
    "other",
  ];
  const list = out.toSorted(
    (a, b) => Number(a.unseen ?? false) - Number(b.unseen ?? false) || order.indexOf(a.kind) - order.indexOf(b.kind),
  );
  return { list: list.slice(0, MAX_FIELDS), more: Math.max(0, list.length - MAX_FIELDS) };
}

/** Who or what a call goes to; empty when it says none. */
export const destination = (subject: ToolSubject) =>
  subject.fields
    .filter((field) => field.kind === "to" || field.kind === "code")
    .map((field) => `${field.path}=${field.value}`)
    .toSorted()
    .join("\n");

export type CallBase = { appId: string; appName: string; tool: string; toolTitle: string; marks: ToolMark[] };
export type CallRead = { subject: ToolSubject; rule: AlwaysSpec | null; prints: Record<string, string> };

/**
 * One call looked into whole: what its card says, what "Always" would cover, and the prints that tell a later change. Throws
 * `CallRefused` for one that isn't put up for approval. It may take long on a call made for that, so the gateway has it done on
 * another thread (call-reader.mts), and only takes the secrets out of what comes back (`masked`).
 */
export async function toolSubject(input: unknown, base: CallBase): Promise<CallRead> {
  const flats = flatten(input);
  const mails = await mailsIn(flats, isMailTool(base));
  const found = read(flats, base.marks, mails);
  const rule = specOf(found, base);
  return {
    subject: {
      kind: "tool",
      ...base,
      fields: found.fields,
      details: found.details,
      ...(found.code.length ? { code: found.code } : {}),
      ...(found.warnings.length ? { warnings: found.warnings } : {}),
      changed: [],
      before: null,
      limit: rule ? limitOf(rule) : null,
    },
    rule,
    prints: printsOf(flats),
  };
}

/** The same with every secret the gateway knows taken out of what will be shown or kept. */
export function masked({ subject, rule, prints }: CallRead, mask: (text: string) => string): CallRead {
  const row = <Row extends { value: string }>(one: Row): Row => ({ ...one, value: mask(one.value) });
  const kept = rule && { ...rule, recipient: mask(rule.recipient) };
  return {
    subject: {
      ...subject,
      fields: subject.fields.map(row),
      details: subject.details.map(row),
      ...(subject.code ? { code: subject.code.map(row) } : {}),
      ...(subject.warnings
        ? { warnings: subject.warnings.map((one) => (one.values ? { ...one, values: one.values.map(mask) } : one)) }
        : {}),
      limit: kept ? limitOf(kept) : null,
    },
    rule: kept,
    prints,
  };
}

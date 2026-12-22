// What an approval card shows of one call (DESIGN.md, 2026-12-21 "Acesso fino"), made from the gateway's own copy of the
// arguments, never from the bot's words: to whom, how much, when and from where in plain words, the rest under "details" with
// secrets masked. And what a limited "Always" covers: this tool, these destinations and everything else as it was, up to an
// amount; only the words of a message and its dates may differ.
import { callHash } from "./call-approvals.mts";
import { readMail, recipientsIn, sameWords, type Mail, type Recipient } from "./call-mail.mts";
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
const MAX_ROWS = 100;
const MAX_VALUE = 400;
const MAX_FIELDS = 30;
/** Recipients a card names one by one; past them it says how many are missing. */
const MAX_TO = 40;
/** Past this many values a call isn't looked into: it is said to be too big, and only its hash speaks for it. */
export const MAX_READ = 2_000;
/** Whole e-mails read in one call, and characters of one recipient that are shown. */
const MAX_MAILS = 5;
const MAX_PERSON = 800;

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
export function flatten(value: unknown, limit = MAX_READ, path = "", key = "", out: Flat[] = [], depth = 0): Flat[] {
  if (out.length > limit) return out;
  if (depth < 12 && value !== null && typeof value === "object") {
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

/** One value as the card writes it. */
export function shown(flat: Flat, mask: (text: string) => string): string {
  if (SECRET_KEY.test(flat.key) && flat.value !== "" && flat.value !== null) return "••••••";
  const value = textOf(flat.value);
  if (value.length > 4_000) return `${plain(mask(value.slice(0, 120)))}… (${size(value.length)})`;
  const masked = plain(mask(value));
  return masked.length > MAX_VALUE ? `${masked.slice(0, MAX_VALUE)}… (${size(value.length)})` : masked;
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

function valueOf(
  flat: Flat,
  kind: FieldKind | "other",
  named: ReadonlySet<string>,
  mask: (text: string) => string,
): CallValue {
  const value = shown(flat, mask);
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

/** What isn't plain to see in a call, said on its card. `values`: what it is about, as the card writes it. */
type Read = {
  flats: Flat[];
  fields: CallField[];
  warnings: CallWarning[];
  /** A whole e-mail in one value: nothing here can tell a new one goes to the same place. */
  opaque: boolean;
};
export type Mails = ReadonlyMap<string, Mail | null>;

/** Every whole e-mail among the arguments, by its path; null for one that can't be read. */
export async function mailsIn(input: unknown): Promise<Mails> {
  const found = new Map<string, Mail | null>();
  const flats = flatten(input);
  if (flats.length > MAX_READ) return found;
  for (const flat of flats)
    if (norm(flat.key) === "raw" && typeof flat.value === "string" && flat.value)
      found.set(flat.path, found.size < MAX_MAILS ? await readMail(flat.value).catch(() => null) : null);
  return found;
}

/** An address first and whole, then the name that goes with it: a name that looks like an address never stands for it. */
function addressText({ address, name }: { address: string; name: string }, mask: (text: string) => string): string {
  const label = plain(mask(name));
  return `${plain(address)}${label ? ` (${label})` : ""}`;
}

/** How many words there are in what was left out of a recipient. */
const pieces = (text: string) => text.split(/[\s,;]+/).filter(Boolean).length;

/** The call's values in plain words, recipients first, and what about them must be said. */
function read(input: unknown, marks: readonly ToolMark[], mask: (text: string) => string, mails: Mails): Read {
  const flats = flatten(input);
  if (flats.length > MAX_READ)
    return { flats: [], fields: [], warnings: [{ kind: "too-big", count: MAX_READ }], opaque: true };
  const currencies = currenciesIn(flats);
  const to: CallField[] = [];
  const rest: CallField[] = [];
  const warnings: CallWarning[] = [];
  let opaque = false;
  let cut = 0;
  /** How much each recipient counts for, if it doesn't fit: an address one, what isn't one its words. */
  const weights: number[] = [];
  const unknown: string[] = [];
  /** What names each recipient that isn't a copy: two that aren't one thing may not agree. */
  const named = new Map<string, Set<string>>();
  const person = (path: string, written: string, value = plain(mask(written))) => {
    // What doesn't fit is counted, word by word: it is never just left out.
    if (written.length > MAX_PERSON) cut += pieces(written.slice(MAX_PERSON));
    weights.push(Math.max(1, pieces(written.slice(0, MAX_PERSON))));
    to.push({
      kind: "to",
      path,
      value: written.length > MAX_PERSON ? `${plain(mask(written.slice(0, MAX_PERSON)))}…` : value,
    });
    if (lookalike(written.slice(0, 10 * MAX_PERSON))) add(warnings, "lookalike", value.slice(0, 120));
  };
  const people = (path: string, list: readonly Recipient[]) =>
    list.forEach((one, index) => {
      const at = index ? `${path}[${index}]` : path;
      if ("address" in one) return person(at, one.address, addressText(one, mask));
      person(at, one.raw);
      add(warnings, "recipients-raw");
    });
  for (const flat of flats) {
    if (hidden(flat.key) || (typeof flat.value === "string" && hidden(flat.value))) add(warnings, "invisible");
    const path = plain(flat.path).slice(0, 200);
    if (norm(flat.key) === "raw" && typeof flat.value === "string") {
      opaque = true;
      const mail = mails.get(flat.path);
      if (!mail) {
        add(warnings, "mail-unread");
        continue;
      }
      for (const header of ["to", "cc", "bcc"] as const)
        people(
          header,
          mail.to.flatMap((one) => (one.header === header ? one.people : [])),
        );
      people(
        "header",
        mail.odd.map((raw) => ({ raw })),
      );
      const names = mail.to.flatMap((one) => one.people.map((each) => ("raw" in each ? each.raw : each.name)));
      if ([mail.subject, mail.text, mail.html, ...names].some((text) => hidden(text ?? ""))) add(warnings, "invisible");
      if (mail.beyond) add(warnings, mail.beyond === "all" ? "mail-too-big" : "mail-beyond-text");
      if (
        mail.beyond !== "all" &&
        mail.html !== null &&
        !(mail.html && mail.text !== null && sameWords(mail.html, mail.text))
      )
        add(warnings, mail.text ? "mail-two-versions" : "mail-formatted");
      continue;
    }
    if (flat.value === null || flat.value === "" || CURRENCY.has(norm(flat.key))) continue;
    const kind = kindOfKey(flat, marks);
    if (norm(flat.key) === "userid" && flat.value === "me") continue; // "The account that calls", in Google's words
    if (!kind) {
      if (!FREE.has(norm(flat.key))) unknown.push(path);
      continue;
    }
    if (typeof flat.value === "boolean") {
      unknown.push(path);
      continue;
    }
    if (kind !== "to") {
      rest.push({ kind, path, ...valueOf(flat, kind, currencies, mask) });
      continue;
    }
    const group = recipientGroup(flat);
    if (group) named.set(group, (named.get(group) ?? new Set()).add(norm(textOf(flat.value))));
    const written = textOf(flat.value);
    // A list of addresses is read piece by piece; a name, a phone or a key is itself, unless it is written in code.
    if (typeof flat.value === "string" && written.includes("@")) people(path, recipientsIn(written));
    else {
      person(path, written);
      if (written.includes("=?")) add(warnings, "recipients-raw");
    }
  }
  const said = [...named.values()];
  if (said.length > 1 && new Set(said.map((one) => [...one].toSorted().join("\n"))).size > 1)
    add(warnings, "recipients-differ");
  for (const amount of flats.filter((flat) => kindOfKey(flat, marks) === "amount")) {
    const { codes } = currencyOf(currencies, amount);
    if (codes.length > 1) add(warnings, "currencies", ...codes);
  }
  if (unknown.length) add(warnings, "unknown", ...unknown.slice(0, 5));
  const hiddenPeople = weights.slice(MAX_TO).reduce((sum, one) => sum + one, cut);
  if (hiddenPeople > 0) warnings.unshift({ kind: "recipients-hidden", count: hiddenPeople });
  const order: FieldKind[] = ["amount", "when", "from", "code"];
  rest.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  if (rest.length > MAX_FIELDS) add(warnings, "more-values");
  return { flats, fields: [...to.slice(0, MAX_TO), ...rest.slice(0, MAX_FIELDS)], warnings, opaque };
}

/** One warning of each kind, with what it is about. */
function add(warnings: CallWarning[], kind: CallWarning["kind"], ...values: string[]) {
  const had = warnings.find((one) => one.kind === kind);
  if (!had) warnings.push({ kind, ...(values.length ? { values } : {}) });
  else if (values.length) had.values = [...new Set([...(had.values ?? []), ...values])].slice(0, 5);
}

const bytes = (count: number) => (count < 1000 ? `${count} B` : size(count));

/** What is inside a whole e-mail, a row each: its words, its formatted version and every part that isn't text. */
function mailRows(path: string, mail: Mail, mask: (text: string) => string) {
  const inside = (name: string, value: string) =>
    value ? [{ path: `${path} › ${name}`, value: shown({ path, key: name, value }, mask) }] : [];
  const files = mail.files.slice(0, MAX_FIELDS).map((file, index) => ({
    path: `${path} › Attachment ${index + 1}`,
    value: `${plain(mask(file.name || "?")).slice(0, 200)} (${plain(file.type).slice(0, 80)}, ${bytes(file.bytes)})`,
  }));
  return [
    ...inside("Subject", mail.subject),
    ...inside("Text", mail.text ?? ""),
    ...(mail.beyond !== "all" &&
    mail.html !== null &&
    !(mail.text !== null && mail.html && sameWords(mail.html, mail.text))
      ? inside("Formatted text", mail.html || "?")
      : []),
    ...files,
    ...(mail.files.length > files.length
      ? [{ path: `${path} › …`, value: `+${mail.files.length - files.length}` }]
      : []),
  ];
}

export function details(input: unknown, mask: (text: string) => string, mails: Mails = new Map()) {
  const flat = flatten(input);
  const more = flat.length > MAX_READ ? `+${MAX_READ - MAX_ROWS}…` : `+${flat.length - MAX_ROWS}`;
  const rows = flat.slice(0, MAX_ROWS).flatMap((one) => {
    const path = plain(one.path).slice(0, 200);
    const mail = mails.get(one.path);
    return [{ path, value: shown(one, mask) }, ...(mail ? mailRows(path, mail, mask) : [])];
  });
  if (flat.length > MAX_ROWS) rows.push({ path: "…", value: more });
  return rows;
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
  mask: (text: string) => string,
): AlwaysSpec | null {
  if (base.marks.includes("deletes")) return null;
  const { flats, fields, warnings, opaque } = read(input, base.marks, mask, new Map());
  if (opaque || warnings.length || flats.length > MAX_ROWS || fields.some((field) => field.kind === "code"))
    return null;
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

/** The words that are a text of their own. A line break in any other ("subject", "title") may become a header of what is sent. */
const LONG = new Set("body text html message content description memo note notes comment snippet".split(" "));
const mayBreak = (key: string, value: string) => LONG.has(norm(key)) || !/[\r\n\v\f\u0085\u2028\u2029]/.test(value);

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

/** A short hash of each value, by its path: what tells that one changed where the card can't show it. Never sent to the page. */
export function printsOf(input: unknown): Record<string, string> {
  const flats = flatten(input);
  if (flats.length > MAX_READ) return {};
  return Object.fromEntries(flats.map((flat) => [plain(flat.path).slice(0, 200), callHash(flat.value).slice(0, 16)]));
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
    out.push({ kind, path, before: one, after: two });
  }
  // A list's own path is told by any of its people's ("to" by "to[2]").
  const told = new Set(out.flatMap((change) => [change.path, change.path.replace(/\[\d+\]$/, "")]));
  for (const path of new Set([...Object.keys(had), ...Object.keys(has)]))
    if (had[path] !== has[path] && !told.has(path))
      out.push({ kind: "other", path, before: sideOf(before, path), after: sideOf(after, path), unseen: true });
  const order = ["amount", "to", "when", "from", "code", "other"];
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

export async function toolSubject(
  input: unknown,
  base: { appId: string; appName: string; tool: string; toolTitle: string; marks: ToolMark[] },
  mask: (text: string) => string,
): Promise<{ subject: ToolSubject; rule: AlwaysSpec | null; prints: Record<string, string> }> {
  const mails = await mailsIn(input);
  const { fields, warnings } = read(input, base.marks, mask, mails);
  const rule = alwaysSpec(input, base, mask);
  return {
    subject: {
      kind: "tool",
      ...base,
      fields,
      details: details(input, mask, mails),
      ...(warnings.length ? { warnings } : {}),
      changed: [],
      before: null,
      limit: rule ? limitOf(rule) : null,
    },
    rule,
    prints: printsOf(input),
  };
}

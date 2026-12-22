// What an approval card shows of one call (DESIGN.md, 2026-12-21 "Acesso fino"), made from the gateway's own copy of the
// arguments, never from the bot's words: to whom, how much, when and from where in plain words, the rest under "details" with
// secrets masked. And what a limited "Always" covers: this tool, these destinations and everything else as it was, up to an
// amount; only the words of a message and its dates may differ.
import { callHash } from "./call-approvals.mts";
import type { CallChange, CallField, CallLimit, CallSubject, CallValue, FieldKind } from "../shared/call-approvals.mts";
import type { ToolMark } from "../shared/tool-access.mts";

const SECRET_KEY =
  /pass(word|wd)?$|secret|token|api[-_]?key|authorization|cookie|credential|cvv|cvc|\bpin\b|private[-_]?key|senha/i;
const MAX_ROWS = 100;
const MAX_VALUE = 400;
const MAX_FIELDS = 30;

/** Text that can't pose as more of the card: no control or direction characters, no line breaks. */
export const plain = (value: string) =>
  value
    .replace(/\r\n?|\n|\u2028|\u2029/g, " ⏎ ")
    // oxlint-disable-next-line no-control-regex -- control characters are exactly what is taken out
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "�");

const size = (chars: number) =>
  chars >= 1_000_000 ? `${(chars / 1_000_000).toFixed(1)} MB` : `${Math.ceil(chars / 1000)} KB`;

export type Flat = { path: string; key: string; value: unknown };

/** Every leaf of the arguments, by its path ("message.to[0]"). */
export function flatten(value: unknown, path = "", key = "", out: Flat[] = [], depth = 0): Flat[] {
  if (depth < 12 && value !== null && typeof value === "object") {
    const entries = Array.isArray(value)
      ? value.map((item, index) => [`${path}[${index}]`, key, item] as const)
      : Object.entries(value).map(([name, item]) => [path ? `${path}.${name}` : name, name, item] as const);
    if (entries.length) {
      for (const [at, name, item] of entries) flatten(item, at, name, out, depth + 1);
      return out;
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

/**
 * The amount a value says, or null. Where the text could be read two ways ("1.240"), the larger one: a limit is never passed by
 * how a number was written.
 */
export function parseAmount(value: unknown, key = ""): number | null {
  let amount: number | null = null;
  if (typeof value === "number") amount = value;
  else if (typeof value === "string") {
    const text = value.replace(/^\s*(R\$|US\$|\$|€|£)\s*/, "").trim();
    if (/^\d+(\.\d{1,2})?$/.test(text)) amount = Number(text);
    else if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(text)) amount = Number(text.replaceAll(".", "").replace(",", "."));
    else if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(text)) amount = Number(text.replaceAll(",", ""));
    else if (/^\d+,\d{1,2}$/.test(text)) amount = Number(text.replace(",", "."));
  }
  if (amount === null || !Number.isFinite(amount) || amount < 0) return null;
  return /cents|centavos/.test(norm(key)) ? amount / 100 : amount;
}

const currencyOf = (flats: readonly Flat[], amount: Flat): string | undefined => {
  const named = flats.find((one) => CURRENCY.has(norm(one.key)) && typeof one.value === "string");
  const code = named ? String(named.value).trim().toUpperCase() : "";
  if (/^[A-Z]{3}$/.test(code)) return code;
  const text = typeof amount.value === "string" ? amount.value : "";
  if (/R\$/.test(text) || norm(amount.key).startsWith("valor")) return "BRL";
  if (/US\$/.test(text)) return "USD";
  return undefined;
};

function valueOf(
  flat: Flat,
  kind: FieldKind | "other",
  flats: readonly Flat[],
  mask: (text: string) => string,
): CallValue {
  const value = shown(flat, mask);
  if (kind === "amount") {
    const amount = parseAmount(flat.value, flat.key);
    const currency = currencyOf(flats, flat);
    return amount === null ? { value } : { value, amount, ...(currency ? { currency } : {}) };
  }
  if (kind === "when" && typeof flat.value === "string") {
    const date = /^(\d{4}-\d{2}-\d{2})$/.exec(flat.value.trim())?.[1];
    return date ? { value, date } : { value };
  }
  return { value };
}

/** The recipients and subject an e-mail sent whole (RFC 822, base64) says in its header; null when it can't be read. */
export function mailHeaders(raw: string): { name: "to" | "cc" | "bcc" | "subject"; value: string }[] | null {
  if (!/^[A-Za-z0-9+/_\-=\s]{16,}$/.test(raw)) return null;
  const text = Buffer.from(raw, "base64").toString("utf8");
  const end = text.search(/\r?\n\r?\n/);
  if (end <= 0) return null;
  const header = text.slice(0, end).replace(/\r?\n[ \t]+/g, " ");
  const out: { name: "to" | "cc" | "bcc" | "subject"; value: string }[] = [];
  for (const line of header.split(/\r?\n/)) {
    const found = /^(to|cc|bcc|subject)[ \t]*:(.*)$/i.exec(line);
    if (!found) continue;
    const value = found[2]!
      .trim()
      .replace(/=\?utf-8\?b\?([A-Za-z0-9+/=]*)\?=\s*/gi, (_all, encoded: string) =>
        Buffer.from(encoded, "base64").toString("utf8"),
      );
    out.push({ name: found[1]!.toLowerCase() as "to", value });
  }
  return out.some((one) => one.name !== "subject") ? out : null;
}

/** The words and the files inside an e-mail sent whole: what a person reads before saying yes to it. */
export function mailBody(raw: string): { text: string; files: string[] } {
  const mail = Buffer.from(raw, "base64").toString("utf8");
  const files: string[] = [];
  for (const [, quoted, encoded] of mail.matchAll(/filename(?:="([^"\r\n]*)"|\*=UTF-8''([^;\r\n]*))/gi)) {
    let name = quoted ?? encoded!;
    if (encoded !== undefined)
      try {
        name = decodeURIComponent(encoded);
      } catch {}
    files.push(name);
  }
  // The first plain text part, else what follows the header of a simple message.
  const parts = mail.split(/\r?\n--[^\r\n]+/);
  const part =
    parts.find((one) => /content-type:\s*text\/plain/i.test(one) && !/content-disposition:\s*attachment/i.test(one)) ??
    mail;
  const at = part.search(/\r?\n\r?\n/);
  let text = at < 0 ? "" : part.slice(at).trim();
  if (/content-transfer-encoding:\s*base64/i.test(part.slice(0, at)))
    text = Buffer.from(text, "base64").toString("utf8");
  return { text, files };
}

type Read = { flats: Flat[]; fields: CallField[]; opaque: boolean };

/** The call's values in plain words, recipients first. */
function read(input: unknown, marks: readonly ToolMark[], mask: (text: string) => string): Read {
  const flats = flatten(input);
  const fields: CallField[] = [];
  let opaque = false;
  for (const flat of flats) {
    if (norm(flat.key) === "raw" && typeof flat.value === "string") {
      // A whole e-mail in one value: who it goes to is inside it.
      opaque = true;
      for (const header of mailHeaders(flat.value) ?? [])
        if (header.name !== "subject")
          fields.push({ kind: "to", path: header.name, value: plain(mask(header.value)).slice(0, MAX_VALUE) });
      continue;
    }
    const kind = kindOfKey(flat, marks);
    if (!kind || flat.value === null || flat.value === "" || typeof flat.value === "boolean") continue;
    fields.push({ kind, path: plain(flat.path).slice(0, 200), ...valueOf(flat, kind, flats, mask) });
  }
  const order: FieldKind[] = ["to", "amount", "when", "from", "code"];
  fields.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return { flats, fields: fields.slice(0, MAX_FIELDS), opaque: opaque || fields.length > MAX_FIELDS };
}

export function details(input: unknown, mask: (text: string) => string) {
  const flat = flatten(input);
  const rows = flat.slice(0, MAX_ROWS).flatMap((one) => {
    const path = plain(one.path).slice(0, 200);
    const row = { path, value: shown(one, mask) };
    const headers = norm(one.key) === "raw" && typeof one.value === "string" ? mailHeaders(one.value) : null;
    if (!headers) return [row];
    const { text, files } = mailBody(one.value as string);
    const inside = (name: string, value: string) =>
      value ? [{ path: `${path} › ${name}`, value: shown({ path, key: name, value }, mask) }] : [];
    return [
      row,
      ...inside(
        "Subject",
        headers
          .filter((header) => header.name === "subject")
          .map((header) => header.value)
          .join(" "),
      ),
      ...inside("Text", text),
      ...inside("Attachments", files.join(", ")),
    ];
  });
  if (flat.length > MAX_ROWS) rows.push({ path: "…", value: `+${flat.length - MAX_ROWS}` });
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
 * a code or inside a whole e-mail (nothing here can tell a new one goes to the same place), or it pays an amount that can't be read.
 */
export function alwaysSpec(
  input: unknown,
  base: { appId: string; tool: string; toolTitle: string; marks: readonly ToolMark[] },
  mask: (text: string) => string,
): AlwaysSpec | null {
  if (base.marks.includes("deletes")) return null;
  const { flats, fields, opaque } = read(input, base.marks, mask);
  if (opaque || flats.length > MAX_ROWS || fields.some((field) => field.kind === "code")) return null;
  const to = fields.filter((field) => field.kind === "to");
  if (!to.length) return null;
  const amounts = fields.filter((field) => field.kind === "amount");
  if (amounts.length > 1 || amounts.some((field) => field.amount === undefined)) return null;
  const amount = amounts[0];
  if (base.marks.includes("pays") && !amount) return null;
  const fixed: Record<string, string> = {};
  const free: string[] = [];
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
    if ((FREE.has(norm(flat.key)) || kind === "when") && typeof flat.value === "string") free.push(flat.path);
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
    max,
  };
}

/** Whether a call is within what a rule covers: the same arguments but for the words, and no more than its amount. */
export function covers(spec: AlwaysSpec, input: unknown): boolean {
  const flats = flatten(input);
  const seen = new Set<string>();
  for (const flat of flats) {
    seen.add(flat.path);
    if (spec.max && flat.path === spec.max.path) {
      const amount = parseAmount(flat.value, flat.key);
      if (amount === null || amount > spec.max.amount) return false;
    } else if (spec.free.includes(flat.path)) {
      if (typeof flat.value !== "string") return false;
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

/** What is different from the request before, value by value. */
export function changes(before: ToolSubject, after: ToolSubject): CallChange[] {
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
  const order = ["amount", "to", "when", "from", "code", "other"];
  return out.toSorted((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)).slice(0, MAX_FIELDS);
}

/** Who or what a call goes to; empty when it says none. */
export const destination = (subject: ToolSubject) =>
  subject.fields
    .filter((field) => field.kind === "to" || field.kind === "code")
    .map((field) => `${field.path}=${field.value}`)
    .toSorted()
    .join("\n");

export function toolSubject(
  input: unknown,
  base: { appId: string; appName: string; tool: string; toolTitle: string; marks: ToolMark[] },
  mask: (text: string) => string,
): { subject: ToolSubject; rule: AlwaysSpec | null } {
  const { fields } = read(input, base.marks, mask);
  const rule = alwaysSpec(input, base, mask);
  return {
    subject: {
      kind: "tool",
      ...base,
      fields,
      details: details(input, mask),
      changed: [],
      before: null,
      limit: rule ? limitOf(rule) : null,
    },
    rule,
  };
}

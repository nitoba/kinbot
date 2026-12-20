// Kinbot's translations, with no library. English is the source and the fallback; a Locale is a catalog that
// has the same keys (the type says so, so a missing key fails the type check, and a test says it again at run time).
// The page (web/src/lib/i18n.ts) and the gateway (server/owner-language.mts) both read this file, so a word is
// translated once. Messages are ICU-style:
//   "Hello, {name}"                                          a value
//   "{count, plural, =0 {No steps} one {# step} other {# steps}}"   a plural (Intl.PluralRules; # is the number)
//   "{kind, select, command {a command} other {a tool}}"   a choice
// A literal brace or `#` inside a plural is written \{ \} \#. There is no other escaping: an apostrophe is an apostrophe.
// Portuguese counts 0 as "one" (Intl.PluralRules does the same), so a message that needs "nenhum" says =0.
import { CATALOG, EN, type MessageKey } from "./catalog.mts";

export type { MessageKey } from "./catalog.mts";

export const LOCALES = ["en", "pt-BR"] as const;
export type Locale = (typeof LOCALES)[number];
/** What Settings keeps: a locale, or "auto" (follow the browser). */
export type Language = "auto" | Locale;
export const LANGUAGES: readonly Language[] = ["auto", ...LOCALES];
export const FALLBACK_LOCALE: Locale = "en";
/** Each language in its own words: a person who can't read the current one still finds theirs. */
export const LANGUAGE_NAMES: Record<Locale, string> = { en: "English", "pt-BR": "Português (Brasil)" };

export const isLanguage = (value: unknown): value is Language =>
  value === "auto" || value === "en" || value === "pt-BR";
export const isLocale = (value: unknown): value is Locale => value === "en" || value === "pt-BR";

/** The language of a BCP 47 tag the app speaks, or null: "pt", "pt-PT" and "pt-BR" are Portuguese; "en-GB" is English. */
export function localeOfTag(tag: string): Locale | null {
  const lower = tag.trim().toLowerCase();
  if (lower === "pt" || lower.startsWith("pt-") || lower.startsWith("pt_")) return "pt-BR";
  if (lower === "en" || lower.startsWith("en-") || lower.startsWith("en_")) return "en";
  return null;
}

/** The first tag of a browser's language list that Kinbot speaks; English when none is ("es", "fr"). */
export function pickLocale(tags: string | readonly string[] | null | undefined): Locale {
  const list = typeof tags === "string" ? [tags] : (tags ?? []);
  for (const tag of list) {
    const found = typeof tag === "string" ? localeOfTag(tag) : null;
    if (found) return found;
  }
  return FALLBACK_LOCALE;
}

/** What the owner's setting means now: their own choice, else what their browser says. */
export function resolveLocale(language: unknown, detected: unknown): Locale {
  if (isLocale(language)) return language;
  return pickLocale(typeof detected === "string" ? detected : null);
}

// ---------- messages ----------

export type Params = Readonly<Record<string, string | number>>;

type Node =
  | { t: "text"; v: string }
  | { t: "arg"; name: string }
  | { t: "number"; name: string }
  | { t: "hash" }
  | { t: "plural"; name: string; cases: Record<string, Node[]> }
  | { t: "select"; name: string; cases: Record<string, Node[]> };

const parsed = new Map<string, Node[]>();

function parse(source: string): Node[] {
  const cached = parsed.get(source);
  if (cached) return cached;
  const pos = { i: 0 };
  const nodes = nodesOf(source, pos, 0, false);
  parsed.set(source, nodes);
  return nodes;
}

function nodesOf(s: string, pos: { i: number }, depth: number, plural: boolean): Node[] {
  const out: Node[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ t: "text", v: text });
    text = "";
  };
  while (pos.i < s.length) {
    const c = s[pos.i]!;
    const next = s[pos.i + 1];
    if (c === "\\" && next !== undefined && "{}#\\".includes(next)) {
      text += next;
      pos.i += 2;
    } else if (c === "}") {
      if (depth === 0) throw new Error(`i18n: unbalanced } in "${s}"`);
      break;
    } else if (c === "#" && plural) {
      flush();
      out.push({ t: "hash" });
      pos.i++;
    } else if (c === "{") {
      flush();
      pos.i++;
      out.push(argOf(s, pos, depth, plural));
    } else {
      text += c;
      pos.i++;
    }
  }
  flush();
  return out;
}

function until(s: string, pos: { i: number }, stops: string): string {
  const start = pos.i;
  while (pos.i < s.length && !stops.includes(s[pos.i]!)) pos.i++;
  return s.slice(start, pos.i).trim();
}

function argOf(s: string, pos: { i: number }, depth: number, plural: boolean): Node {
  const name = until(s, pos, ",}");
  if (!name) throw new Error(`i18n: empty argument in "${s}"`);
  if (s[pos.i] === "}") {
    pos.i++;
    return { t: "arg", name };
  }
  pos.i++; // the comma
  const type = until(s, pos, ",}");
  if (type === "number") {
    until(s, pos, "}");
    pos.i++;
    return { t: "number", name };
  }
  if (type !== "plural" && type !== "select") throw new Error(`i18n: unknown type "${type}" in "${s}"`);
  if (s[pos.i] !== ",") throw new Error(`i18n: ${type} needs cases in "${s}"`);
  pos.i++;
  const cases: Record<string, Node[]> = {};
  for (;;) {
    while (/\s/.test(s[pos.i] ?? "")) pos.i++;
    if (pos.i >= s.length) throw new Error(`i18n: unclosed ${type} in "${s}"`);
    if (s[pos.i] === "}") {
      pos.i++;
      break;
    }
    const selector = until(s, pos, "{ \t\n");
    while (/\s/.test(s[pos.i] ?? "")) pos.i++;
    if (s[pos.i] !== "{") throw new Error(`i18n: case "${selector}" has no body in "${s}"`);
    pos.i++;
    cases[selector] = nodesOf(s, pos, depth + 1, plural || type === "plural");
    if (s[pos.i] !== "}") throw new Error(`i18n: unclosed case "${selector}" in "${s}"`);
    pos.i++;
  }
  if (!cases.other) throw new Error(`i18n: ${type} needs an "other" case in "${s}"`);
  return { t: type, name, cases };
}

const rules = new Map<string, Intl.PluralRules>();
const numbers = new Map<string, Intl.NumberFormat>();
const pluralRules = (locale: Locale) =>
  rules.get(locale) ?? (rules.set(locale, new Intl.PluralRules(locale)), rules.get(locale)!);
const numberFormat = (locale: Locale, options?: Intl.NumberFormatOptions) => {
  const key = `${locale}:${JSON.stringify(options ?? {})}`;
  return numbers.get(key) ?? (numbers.set(key, new Intl.NumberFormat(locale, options)), numbers.get(key)!);
};

function render(nodes: Node[], locale: Locale, params: Params, count: number | null): string {
  let out = "";
  for (const node of nodes) {
    switch (node.t) {
      case "text":
        out += node.v;
        break;
      case "arg":
        out += node.name in params ? String(params[node.name]) : `{${node.name}}`;
        break;
      case "number":
        out += node.name in params ? numberFormat(locale).format(Number(params[node.name])) : `{${node.name}}`;
        break;
      case "hash":
        out += count === null ? "#" : numberFormat(locale).format(count);
        break;
      case "plural": {
        const value = Number(params[node.name]);
        if (!(node.name in params) || Number.isNaN(value)) {
          out += `{${node.name}}`;
          break;
        }
        const chosen = node.cases[`=${value}`] ?? node.cases[pluralRules(locale).select(value)] ?? node.cases.other!;
        out += render(chosen, locale, params, value);
        break;
      }
      case "select": {
        const chosen = node.cases[String(params[node.name])] ?? node.cases.other!;
        out += render(chosen, locale, params, count);
        break;
      }
    }
  }
  return out;
}

/** The message for `key` in `locale`, English when the catalog has no such key (a catalog that is out of date), with `params` filled in. */
export function translate(locale: Locale, key: MessageKey, params: Params = {}): string {
  const source = (CATALOG[locale] as Partial<Record<MessageKey, string>>)[key] ?? EN[key];
  return render(parse(source), locale, params, null);
}

/** The names a message takes, for the test that keeps two locales in step. */
export function paramNames(source: string): string[] {
  const names = new Set<string>();
  const walk = (nodes: Node[]) => {
    for (const node of nodes) {
      if (node.t === "arg" || node.t === "number") names.add(node.name);
      if (node.t === "plural" || node.t === "select") {
        names.add(node.name);
        for (const branch of Object.values(node.cases)) walk(branch);
      }
    }
  };
  walk(parse(source));
  return [...names].toSorted();
}

// ---------- formats ----------

const dateFormats = new Map<string, Intl.DateTimeFormat>();
const dateFormat = (locale: Locale, options: Intl.DateTimeFormatOptions) => {
  const key = `${locale}:${JSON.stringify(options)}`;
  return (
    dateFormats.get(key) ?? (dateFormats.set(key, new Intl.DateTimeFormat(locale, options)), dateFormats.get(key)!)
  );
};

export const formatNumber = (locale: Locale, value: number, options?: Intl.NumberFormatOptions) =>
  numberFormat(locale, options).format(value);

/** An amount of money: `formatMoney("pt-BR", 50, "BRL")` is "R$ 50,00" (a no-break space after the sign), `formatMoney("en", 50, "USD")` "$50.00". */
export const formatMoney = (locale: Locale, amount: number, currency: string, options?: Intl.NumberFormatOptions) =>
  numberFormat(locale, { style: "currency", currency, ...options }).format(amount);

export type DateStyle =
  "date" | "dateLong" | "time" | "dateTime" | "weekdayTime" | "monthDay" | "dayMonthLong" | "monthLong";
const DATE_OPTIONS: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  date: { dateStyle: "medium" },
  dateLong: { dateStyle: "long" },
  time: { hour: "numeric", minute: "2-digit" },
  dateTime: { dateStyle: "medium", timeStyle: "short" },
  weekdayTime: { weekday: "short", hour: "numeric", minute: "2-digit" },
  monthDay: { month: "short", day: "numeric" },
  dayMonthLong: { month: "long", day: "numeric" }, // "9 de dezembro", "December 9"
  monthLong: { month: "long" }, // "dezembro", "December"
};

export const formatDate = (locale: Locale, value: Date | number, style: DateStyle = "date", timeZone?: string) =>
  dateFormat(locale, { ...DATE_OPTIONS[style], ...(timeZone ? { timeZone } : {}) }).format(value);

/** "A, B and C" ("A, B e C" in Portuguese). */
export const formatList = (locale: Locale, items: readonly string[]) =>
  new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(items);

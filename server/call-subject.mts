// What an approval card shows of one call (DESIGN.md, 2026-12-21 "Acesso fino"), made from the gateway's own copy of the
// arguments, never from the bot's words. Secrets are masked; what is too long to read is said by its size.

const SECRET_KEY =
  /pass(word|wd)?$|secret|token|api[-_]?key|authorization|cookie|credential|cvv|cvc|\bpin\b|private[-_]?key|senha/i;
const MAX_ROWS = 100;
const MAX_VALUE = 400;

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

/** One value as the card writes it. */
export function shown(flat: Flat, mask: (text: string) => string): string {
  if (SECRET_KEY.test(flat.key) && flat.value !== "" && flat.value !== null) return "••••••";
  const value = typeof flat.value === "string" ? flat.value : (JSON.stringify(flat.value) ?? "");
  if (value.length > 4_000) return `${plain(mask(value.slice(0, 120)))}… (${size(value.length)})`;
  const masked = plain(mask(value));
  return masked.length > MAX_VALUE ? `${masked.slice(0, MAX_VALUE)}… (${size(value.length)})` : masked;
}

export function details(input: unknown, mask: (text: string) => string) {
  const flat = flatten(input);
  const rows = flat.slice(0, MAX_ROWS).map((one) => ({ path: plain(one.path).slice(0, 200), value: shown(one, mask) }));
  if (flat.length > MAX_ROWS) rows.push({ path: "…", value: `+${flat.length - MAX_ROWS}` });
  return rows;
}

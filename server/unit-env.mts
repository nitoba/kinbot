// The `Environment=` lines of a service unit, read the way systemd reads them. A service written again keeps the person's own
// lines (`kinbot service install`, the move to Bun), and `kinbot import-threebot` carries them into the new unit.

/**
 * The assignments of one `Environment=` line: separated by white space, each one either bare or wrapped whole in double or
 * single quotes (`Environment="A=1 2" B=3 'C=4'`). Inside double quotes `\"` and `\\` are escapes.
 */
export function parseEnvironmentLine(value: string): [string, string][] {
  const out: [string, string][] = [];
  let i = 0;
  while (i < value.length) {
    while (i < value.length && /\s/.test(value[i])) i++;
    if (i >= value.length) break;
    let token = "";
    const quote = value[i] === '"' || value[i] === "'" ? value[i] : "";
    if (quote) i++;
    while (i < value.length && (quote ? value[i] !== quote : !/\s/.test(value[i]))) {
      if (value[i] === "\\" && i + 1 < value.length) {
        const [char, used] = unescape(value, i + 1);
        token += char;
        i += 1 + used;
        continue;
      }
      token += value[i++];
    }
    if (quote) i++; // the closing quote
    const eq = token.indexOf("=");
    if (eq > 0) out.push([token.slice(0, eq), token.slice(eq + 1)]);
  }
  return out;
}

const C_ESCAPES: Record<string, string> = {
  a: "\x07",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  s: " ",
  "\\": "\\",
  '"': '"',
  "'": "'",
};

/** One C escape as systemd reads it (after the backslash): `\n`, `\t`, `\x41`, `\101`, `\s`, `\\`, `\"`. Anything else keeps its backslash. */
function unescape(value: string, at: number): [string, number] {
  const char = value[at];
  if (char in C_ESCAPES) return [C_ESCAPES[char], 1];
  const hex = /^x([0-9a-fA-F]{2})/.exec(value.slice(at, at + 3));
  if (hex) return [String.fromCharCode(Number.parseInt(hex[1], 16)), 3];
  const octal = /^([0-7]{3})/.exec(value.slice(at, at + 3));
  if (octal) return [String.fromCharCode(Number.parseInt(octal[1], 8)), 3];
  return ["\\" + char, 1];
}

/** The settings Kinbot writes into every unit itself: what an installed unit says about them is replaced, never carried over. */
const OWN_ENV = new Set(["PATH", "KINBOT_HOME", "KINBOT_SERVICE"]);

/** What the person put in the installed unit that a regenerated one has to keep: their own `Environment=` assignments. */
export function ownerEnvironment(text: string, own: ReadonlySet<string> = OWN_ENV): [string, string][] {
  const found: [string, string][] = [];
  for (const line of text.split("\n")) {
    const m = /^Environment=(.*)$/.exec(line);
    if (m) for (const pair of parseEnvironmentLine(m[1])) if (!own.has(pair[0])) found.push(pair);
  }
  return found;
}

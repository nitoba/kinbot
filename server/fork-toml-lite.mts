// fork: a small TOML reader for Codex's `~/.codex/config.toml` (issue #82, part 2). It understands what that file uses: tables and
// dotted tables (`[mcp_servers.fs.env]`), arrays of tables, dotted keys, basic and literal strings (single and multi-line),
// numbers, booleans, dates (kept as text), arrays (over several lines, with comments) and inline tables. It only reads: Kinbot
// never writes the user's Codex file. A file it can't read throws, and the caller says so in words.

/** Every table has no prototype: a key can never reach `Object.prototype`, and a lookup never finds an inherited property. */
type Table = { [key: string]: unknown };
const table = (): Table => Object.create(null) as Table;
const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

class Reader {
  at = 0;
  readonly source: string;
  constructor(source: string) {
    this.source = source;
  }
  get done() {
    return this.at >= this.source.length;
  }
  peek(length = 1) {
    return this.source.slice(this.at, this.at + length);
  }
  fail(what: string): never {
    const line = this.source.slice(0, this.at).split("\n").length;
    throw new Error(`TOML: ${what} (line ${line})`);
  }
  /** Spaces and tabs only. */
  blanks() {
    while (this.peek() === " " || this.peek() === "\t") this.at++;
  }
  /** Spaces, comments and new lines. */
  space() {
    for (;;) {
      this.blanks();
      if (this.peek() === "#") while (!this.done && this.peek() !== "\n") this.at++;
      else if (this.peek() === "\n" || this.peek() === "\r") this.at++;
      else return;
    }
  }
}

const BARE = /[A-Za-z0-9_-]/;

function keyPath(r: Reader): string[] {
  const parts: string[] = [];
  for (;;) {
    r.blanks();
    const first = r.peek();
    if (first === '"' || first === "'") parts.push(string(r));
    else {
      const start = r.at;
      while (BARE.test(r.peek()) && !r.done) r.at++;
      if (r.at === start) r.fail("expected a key");
      parts.push(r.source.slice(start, r.at));
    }
    if (FORBIDDEN.has(parts.at(-1)!)) r.fail(`the key "${parts.at(-1)}" isn't allowed`);
    r.blanks();
    if (r.peek() === ".") r.at++;
    else return parts;
  }
}

const ESCAPES: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" };

function string(r: Reader): string {
  const quote = r.peek();
  const multi = r.peek(3) === quote.repeat(3);
  r.at += multi ? 3 : 1;
  if (multi && r.peek() === "\n") r.at++;
  let out = "";
  for (;;) {
    if (r.done) r.fail("a string isn't closed");
    const char = r.peek();
    if (multi ? r.peek(3) === quote.repeat(3) : char === quote) {
      r.at += multi ? 3 : 1;
      return out;
    }
    if (!multi && char === "\n") r.fail("a string isn't closed");
    if (quote === '"' && char === "\\") {
      const next = r.source[r.at + 1] ?? "";
      if (next === "u" || next === "U") {
        const length = next === "u" ? 4 : 8;
        out += String.fromCodePoint(parseInt(r.source.slice(r.at + 2, r.at + 2 + length), 16));
        r.at += 2 + length;
      } else if (multi && (next === "\n" || next === " " || next === "\r")) {
        r.at++;
        while (/\s/.test(r.peek()) && !r.done) r.at++;
      } else {
        if (!(next in ESCAPES)) r.fail("an unknown escape");
        out += ESCAPES[next];
        r.at += 2;
      }
    } else {
      out += char;
      r.at++;
    }
  }
}

function value(r: Reader): unknown {
  r.blanks();
  const char = r.peek();
  if (char === '"' || char === "'") return string(r);
  if (char === "[") {
    r.at++;
    const items: unknown[] = [];
    for (;;) {
      r.space();
      if (r.peek() === "]") {
        r.at++;
        return items;
      }
      items.push(value(r));
      r.space();
      if (r.peek() === ",") r.at++;
      else if (r.peek() !== "]") r.fail("expected , or ]");
    }
  }
  if (char === "{") {
    r.at++;
    const inline: Table = table();
    for (;;) {
      r.blanks();
      if (r.peek() === "}") {
        r.at++;
        return inline;
      }
      const path = keyPath(r);
      r.blanks();
      if (r.peek() !== "=") r.fail("expected =");
      r.at++;
      assign(inline, path, value(r), r);
      r.blanks();
      if (r.peek() === ",") r.at++;
      else if (r.peek() !== "}") r.fail("expected , or }");
    }
  }
  const start = r.at;
  while (!r.done && !/[\s,\]}#]/.test(r.peek())) r.at++;
  const word = r.source.slice(start, r.at);
  if (word === "true") return true;
  if (word === "false") return false;
  const number = word.replace(/_/g, "");
  if (/^[+-]?(\d+)(\.\d+)?([eE][+-]?\d+)?$/.test(number)) return Number(number);
  if (/^0x[0-9a-fA-F]+$/.test(number)) return parseInt(number, 16);
  if (/^[+-]?(inf|nan)$/.test(word)) return Number(word.replace("inf", "Infinity"));
  if (/^\d{4}-\d\d-\d\d/.test(word) || /^\d\d:\d\d:\d\d/.test(word)) return word;
  return r.fail(`didn't understand the value "${word.slice(0, 20)}"`);
}

function assign(target: Table, path: string[], item: unknown, r: Reader) {
  let holder = target;
  for (const part of path.slice(0, -1)) {
    const next = holder[part];
    if (next === undefined) holder = holder[part] = table();
    else if (Array.isArray(next)) holder = next[next.length - 1] as Table;
    else if (next && typeof next === "object") holder = next as Table;
    else r.fail(`"${part}" is already a value`);
  }
  holder[path[path.length - 1]!] = item;
}

/** Parses TOML text into plain objects, arrays and values. */
export function parseToml(source: string): Table {
  const r = new Reader(source);
  const root: Table = table();
  let current = root;
  for (;;) {
    r.space();
    if (r.done) return root;
    if (r.peek() === "[") {
      const array = r.peek(2) === "[[";
      r.at += array ? 2 : 1;
      const path = keyPath(r);
      r.blanks();
      if (r.peek(array ? 2 : 1) !== (array ? "]]" : "]")) r.fail("expected ]");
      r.at += array ? 2 : 1;
      const parent: Table = root;
      let holder = parent;
      for (const part of path.slice(0, -1)) {
        const next = holder[part];
        if (next === undefined) holder = holder[part] = table();
        else holder = (Array.isArray(next) ? next[next.length - 1] : next) as Table;
      }
      const last = path[path.length - 1]!;
      if (array) {
        const list = (holder[last] ??= []) as Table[];
        const entry: Table = table();
        list.push(entry);
        current = entry;
      } else current = (holder[last] ??= table()) as Table;
    } else {
      const path = keyPath(r);
      r.blanks();
      if (r.peek() !== "=") r.fail("expected =");
      r.at++;
      assign(current, path, value(r), r);
    }
    r.blanks();
    if (r.peek() === "#") while (!r.done && r.peek() !== "\n") r.at++;
    if (!r.done && r.peek() !== "\n" && r.peek() !== "\r") r.fail("expected the end of the line");
  }
}

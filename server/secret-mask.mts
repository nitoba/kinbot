// (#67) Keeps a secret a bot printed out of the chat, the audit and the logs. Text leaves the gateway through a few doors (the
// T3 socket and its history, the audit store, the log); each one runs it through `mask`, which swaps
//   - a value the gateway knows (a Vault password or token, a Kinbot token), exactly, and
//   - anything shaped like a credential (`secret-shapes.mts`, the same list the Memory tab refuses),
// for a mark (`shared/secret-mark.mts`). The page draws the mark as a chip; only the owner's request to `reveal` it gives the
// value back, for as long as the page shows it (REVEAL_MS).
//
// Cost: a frame or page with nothing to mask costs one pass of two matchers (measured in the test: a megabyte in a few ms) and is
// forwarded as it came; only one with a hit is parsed, masked string by string and written again.
import { createHmac, randomBytes } from "node:crypto";
import { fromPerson } from "../shared/turn.mts";
import { secretMark, secretMarkPattern } from "../shared/secret-mark.mts";
import { privateKeyBlockPattern, SHAPE_PREFILTER, secretShapePattern, STREAM_OPENERS } from "./secret-shapes.mts";

const MAX_REMEMBERED = 5000;
const MAX_VALUE = 4000;

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
/** What a value looks like inside a JSON string literal, so a frame that hasn't been parsed can be checked for it. */
const jsonForm = (value: string) => JSON.stringify(value).slice(1, -1);

/**
 * Whether a known value is worth masking by itself. A short word would hide that word everywhere ("password"), so a value must be
 * 8 characters or more, or 6 or 7 with a digit or a symbol in it. A shorter secret is not masked and is a known limit.
 */
export function maskableValue(value: string): boolean {
  if (value.length > MAX_VALUE || value.length < 6) return false;
  if (value.length >= 8) return true;
  return /[^A-Za-z]/u.test(value);
}

/**
 * A matcher for the known values. `bounded`: one of 6 or 7 characters only where no word character touches it ("secret1" is not inside
 * "mysecret10"). The raw-frame prefilter is not bounded: in raw JSON a newline is the two characters `\n`, so the character before a
 * value is a letter there; the boundary is asked of the decoded string.
 */
const matcher = (values: string[], bounded: boolean) =>
  values.length
    ? new RegExp(
        values
          .toSorted((a, b) => b.length - a.length)
          .map((value) =>
            bounded && value.length < 8
              ? `(?<![\\p{L}\\p{N}_])${escapeRegex(value)}(?![\\p{L}\\p{N}_])`
              : escapeRegex(value),
          )
          .join("|"),
        "gu",
      )
    : null;

/**
 * Where T3 puts the person's own messages, as the path of keys from the root of a frame or a page (array positions don't count): a
 * request's answer (`exit.value`), a stream's snapshot and event (`values[].projection`, `values[].event.payload`), and a history page.
 * An owner message anywhere else, a bot's tool input included, is masked like any other text.
 */
const OWNER_POSITIONS = new Set([
  "exit.value.turnItems",
  "exit.value.visibleTurnItems.item",
  "exit.value.messages",
  "values.projection.turnItems",
  "values.projection.visibleTurnItems.item",
  "values.projection.messages",
  "values.event.payload",
  "turnItems",
  "visibleTurnItems.item",
  "messages",
]);
/** Every path that leads to one of those, so the walk stops carrying a path once it can't match. */
const prefixesOf = (positions: ReadonlySet<string>) =>
  new Set(
    [...positions].flatMap((position) => {
      const keys = position.split(".");
      return keys.map((_, at) => keys.slice(0, at + 1).join("."));
    }),
  );
type OwnerRules = { positions: ReadonlySet<string>; prefixes: ReadonlySet<string> };
const ownerRules = (positions: string[]): OwnerRules => {
  const set = new Set(positions);
  return { positions: set, prefixes: prefixesOf(set) };
};
const T3_OWNER = ownerRules([...OWNER_POSITIONS]);
/** A linked thread read through T3's link: the stream's snapshot and upsert, and the read's items (`routes/machines.mts`). */
const LINKED_STREAM_OWNER = ownerRules(["snapshot.visibleTurnItems.item", "snapshot.turnItems", "item"]);
const LINKED_READ_OWNER = ownerRules(["items"]);
/**
 * (#179) A turn item T3 is still writing: an assistant reply that streams (`streaming: true`) or a tool whose output grows. T3 sends
 * such an item again whole, the text so far, at every chunk; the tail of these fields (of each string in one, when it is an object
 * such as `{ stdout }`) is held back while it could be the start of a secret (`holdTail`). A projection's message has no `type`.
 */
const LIVE_STATUSES = new Set(["running", "inProgress", "in_progress", "streaming"]);
const STREAMED_FIELDS = new Set(["text", "output", "aggregatedOutput"]);
const isLiveItem = (item: Record<string, unknown>) =>
  item.streaming === true || (typeof item.type === "string" && LIVE_STATUSES.has(item.status as string));
/** What a raw frame must hold before a live item or a search snippet can be in it. */
const LIVE_PREFILTER = /"streaming":\s*true|"status":\s*"(?:running|inProgress|in_progress|streaming)"|"snippet":/u;
/** A search snippet's tail is held only from this long: a cut word ("glas…") is no secret, and a snippet that lost its last letters reads badly. */
const SNIPPET_MIN_TAIL = 4;
/** A snippet that starts inside a token: a run this long of a token's characters, with a letter and a digit in it. */
const SNIPPET_LEAD = /^(…?)([A-Za-z0-9_+/=.-]{16,})/u;
/** How far back a match that holds the cut can start (the longest shape is a JWT; a key block is looked for on its own). */
const MATCH_WINDOW = 10_000;

/** A message the person wrote: a turn item (`type`) or a projection message (`role`), and not an automation or a bot. */
const isOwnerMessage = (item: Record<string, unknown>) =>
  (item.type === "user_message" || item.role === "user") && fromPerson(item);

export type Masker = ReturnType<typeof createMasker>;

export function createMasker({ key = randomBytes(32) }: { key?: Buffer } = {}) {
  /** id -> value, for every secret masked or known; what `reveal` reads. In memory only, bounded. */
  const remembered = new Map<string, string>();
  let known: string[] = [];
  let knownText: RegExp | null = null;
  let knownRaw: RegExp | null = null;
  /** The same two without the global flag, which `test` would carry from one call to the next. */
  let knownTextTest: RegExp | null = null;
  let knownRawTest: RegExp | null = null;

  const idOf = (value: string) => createHmac("sha256", key).update(`kinbot-secret:${value}`).digest("hex").slice(0, 12);
  function remember(value: string) {
    const id = idOf(value);
    if (!remembered.has(id)) {
      remembered.set(id, value);
      if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value as string);
    }
    return id;
  }
  const markOf = (value: string) => secretMark(remember(value));

  /** The values the gateway keeps secret now: every call replaces the list. */
  function setKnown(values: Iterable<string>) {
    known = [...new Set([...values].filter(maskableValue))];
    knownText = matcher(known, true);
    // A raw frame holds the value as JSON writes it, so that form is looked for too (a quote or a backslash in a password).
    knownRaw = matcher([...new Set(known.flatMap((value) => [value, jsonForm(value)]))], false);
    knownTextTest = knownText && new RegExp(knownText.source, "u");
    knownRawTest = knownRaw && new RegExp(knownRaw.source, "u");
    for (const value of known) remember(value);
  }

  const shape = secretShapePattern();
  const keyBlock = privateKeyBlockPattern();
  const shapeCheck = new RegExp(shape.source, "u");

  /** Whether `text` holds anything to mask. */
  const hasSecret = (text: string) => shapeCheck.test(text) || (knownTextTest?.test(text) ?? false);

  /**
   * (#179) Where the tail of `text` that could still turn into a secret begins (`text.length` when none does): a beginning of a known
   * value or of a shape's opener, an opener and what may follow it, or a key block with no footer yet. A cut that falls inside a
   * whole secret moves to that secret's start, so the text before the cut never holds a piece of one.
   */
  function pendingStart(text: string): number {
    const n = text.length;
    let start = n;
    for (const { openers, rest, max } of STREAM_OPENERS)
      for (const opener of openers) {
        for (let k = Math.min(opener.length - 1, n); k > 0 && n - k < start; k--)
          if (text.endsWith(opener.slice(0, k))) {
            start = n - k;
            break;
          }
        for (let at = text.indexOf(opener, Math.max(0, n - opener.length - max)); at !== -1 && at < start;)
          if (rest.test(text.slice(at + opener.length))) start = at;
          else at = text.indexOf(opener, at + 1);
      }
    for (const value of known) {
      const first = value.charCodeAt(0);
      // A whole value at the end is held only when it is short: a letter after it would make it a word (`matcher`, bounded).
      for (let at = Math.max(0, n - value.length + (value.length >= 8 ? 1 : 0)); at < start; at++)
        if (text.charCodeAt(at) === first && value.startsWith(text.slice(at))) {
          start = at;
          break;
        }
    }
    if (text.includes("-----BEGIN"))
      for (const found of text.matchAll(privateKeyBlockPattern()))
        if (found.index + found[0].length === n) start = Math.min(start, found.index);
    if (start === n) return n;
    // A whole secret the cut falls inside: the cut moves to its start (and again, should that land inside another).
    const from = Math.max(0, start - MATCH_WINDOW);
    const window = text.slice(from);
    const ranges = [secretShapePattern(), ...(knownText ? [new RegExp(knownText.source, "gu")] : [])].flatMap(
      (pattern) =>
        [...window.matchAll(pattern)].map(
          (found) => [from + found.index, from + found.index + found[0].length] as const,
        ),
    );
    if (text.includes("-----BEGIN"))
      for (const found of text.matchAll(privateKeyBlockPattern()))
        ranges.push([found.index, found.index + found[0].length]);
    for (let moved = true; moved;) {
      moved = false;
      for (const [begin, end] of ranges)
        if (begin < start && start < end) {
          start = begin;
          moved = true;
        }
    }
    return start;
  }

  /** (#179) A live item's text: masked, with the tail that could still become a secret left out until it can't. */
  function holdTail(text: string): string {
    return mask(text.slice(0, pendingStart(text)));
  }

  /**
   * (#180) A search snippet, which T3 cuts out of a message (or a notification's text, cut to fit): masked, with a tail that is the
   * start of a secret cut off ("…"), and a start that is the end of a token (a long run of a token's characters with a letter and a
   * digit) taken as a secret.
   */
  function maskSnippet(snippet: string): string {
    // A snippet that says it was cut ("…") is read without that mark, so a token just before it is still seen as cut.
    const text = snippet.endsWith("…") ? snippet.slice(0, -1) : snippet;
    const cut = pendingStart(text);
    let out =
      text.length - cut >= SNIPPET_MIN_TAIL
        ? `${mask(text.slice(0, cut))}…`
        : `${mask(text)}${text === snippet ? "" : "…"}`;
    const lead = SNIPPET_LEAD.exec(out);
    if (lead && /\d/u.test(lead[2]) && /[A-Za-z]/u.test(lead[2]))
      out = `${lead[1]}${markOf(lead[2])}${out.slice(lead[0].length)}`;
    return out;
  }

  /** `text` with every secret in it swapped for its mark. */
  function mask(text: string): string {
    if (!text || !hasSecret(text)) return text;
    let out = text.replace(keyBlock, (found) => markOf(found));
    if (knownText) out = out.replace(knownText, (found) => markOf(found));
    return out.replace(shape, (found) => markOf(found));
  }

  /**
   * `value` with the secrets in every string of it masked (objects and lists are copied only where something changed).
   *
   * With `positions` (a socket frame or a page of history) the text of a message the person wrote themselves (`user_message` or
   * `role: "user"`, `fromPerson`) is left as it is, but only where T3 puts turn items and messages (`OWNER_POSITIONS`, matched on the
   * exact path of keys, so a bot's tool input that merely looks like one, at any depth, is masked): it is theirs, and "Try again" and
   * Copy send it from what the page holds, which a mark would replace. A message another bot or a routine wrote is masked.
   * `path` is the keys so far, or null once no position can match below it. `hold` (what T3 sends: a frame, a page, a linked
   * thread) holds back the tail of an item T3 is still writing (#179); `tail` says this value is inside such a field.
   */
  function walk<T>(value: T, path: string | null, rules: OwnerRules = T3_OWNER, hold = false, tail = false): T {
    if (typeof value === "string") return (tail ? holdTail(value) : mask(value)) as T;
    if (Array.isArray(value)) {
      let changed: unknown[] | null = null;
      value.forEach((item, index) => {
        const next = walk(item, path, rules, hold, tail);
        if (next !== item) (changed ??= [...value])[index] = next;
      });
      return (changed ?? value) as T;
    }
    if (value && typeof value === "object") {
      const item = value as Record<string, unknown>;
      if (path !== null && rules.positions.has(path) && isOwnerMessage(item)) return value;
      const live = hold && isLiveItem(item);
      let changed: Record<string, unknown> | null = null;
      for (const [name, field] of Object.entries(item)) {
        const here = path === null ? null : path === "" ? name : `${path}.${name}`;
        const next =
          typeof field === "string" && name === "snippet"
            ? maskSnippet(field)
            : walk(
                field,
                here !== null && rules.prefixes.has(here) ? here : null,
                rules,
                hold,
                tail || (live && STREAMED_FIELDS.has(name)),
              );
        if (next !== field) (changed ??= { ...item })[name] = next;
      }
      return (changed ?? value) as T;
    }
    return value;
  }
  function maskValue<T>(value: T): T {
    return walk(value, null);
  }
  /** An item of a linked thread's live stream, with the person's own messages left as they wrote them. */
  function maskLinkedItem<T>(value: T): T {
    return walk(value, "", LINKED_STREAM_OWNER, true);
  }
  /** A linked thread's read, the same. */
  function maskLinkedRead<T>(value: T): T {
    return walk(value, "", LINKED_READ_OWNER, true);
  }

  /**
   * A JSON text (a socket frame, a response body): as it came when nothing in it can be a secret, else parsed, masked on the decoded
   * strings and written again. The raw text is only a cheap filter (the beginnings of the shapes, the known values as JSON writes
   * them): JSON writes a newline as `\n`, which would hide the start of a token that follows it from the shapes themselves.
   */
  function maskJsonText(raw: string): string {
    if (!raw || !(SHAPE_PREFILTER.test(raw) || (knownRawTest?.test(raw) ?? false) || LIVE_PREFILTER.test(raw)))
      return raw;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return mask(raw); // not JSON after all: it is text
    }
    const masked = walk(parsed, "", T3_OWNER, true);
    return masked === parsed ? raw : JSON.stringify(masked);
  }

  /**
   * (#180) What the page sends back after an edit of text it was shown masked, with each mark put back as the value it stands for,
   * but only where that value is already in `original` (what is stored now): a mark never becomes text that was not there, and the
   * page's masked copy is never saved over the original.
   */
  function restore<T>(incoming: T, original: unknown): T {
    const stored: string[] = [];
    const collect = (value: unknown) => {
      // Masking what is stored remembers each secret in it under its mark's id: a mark the page kept from before a restart is known.
      if (typeof value === "string") stored.push((mask(value), value));
      else if (value && typeof value === "object") for (const item of Object.values(value)) collect(item);
    };
    collect(original);
    const put = (value: unknown): unknown => {
      if (typeof value === "string")
        return value.includes("⟦")
          ? value.replace(secretMarkPattern(), (mark, id: string) => {
              const secret = remembered.get(id);
              return secret !== undefined && stored.some((text) => text.includes(secret)) ? secret : mark;
            })
          : value;
      if (Array.isArray(value)) return value.map(put);
      if (value && typeof value === "object")
        return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, put(item)]));
      return value;
    };
    return put(incoming) as T;
  }

  return {
    mask,
    restore,
    maskSnippet,
    holdTail,
    pendingStart,
    maskValue,
    maskLinkedItem,
    maskLinkedRead,
    maskJsonText,
    maskBody: (body: Buffer): Buffer => {
      const text = body.toString("utf8");
      const next = maskJsonText(text);
      return next === text ? body : Buffer.from(next, "utf8");
    },
    setKnown,
    /** The secret behind a mark, or null when this process has not seen it (after a restart, a value that was only shaped like one). */
    reveal: (id: string): string | null => remembered.get(id) ?? null,
    stats: () => ({ known: known.length, remembered: remembered.size }),
  };
}

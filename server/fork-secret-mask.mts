// fork (#67): keeps a secret a bot printed out of the chat, the audit and the logs. Text leaves the gateway through a few doors (the
// T3 socket and its history, the audit store, the log); each one runs it through `mask`, which swaps
//   - a value the gateway knows (a Vault password or token, a Kinbot token), exactly, and
//   - anything shaped like a credential (`fork-secret-shapes.mts`, the same list the Memory tab refuses),
// for a mark (`shared/fork-secret-mark.mts`). The page draws the mark as a chip; only the owner's request to `reveal` it gives the
// value back, for as long as the page shows it (REVEAL_MS).
//
// Cost: a frame or page with nothing to mask costs one pass of two matchers (measured in the test: a megabyte in a few ms) and is
// forwarded as it came; only one with a hit is parsed, masked string by string and written again.
import { createHmac, randomBytes } from "node:crypto";
import { fromPerson } from "../shared/fork-turn.mts";
import { secretMark } from "../shared/fork-secret-mark.mts";
import { privateKeyBlockPattern, SHAPE_PREFILTER, secretShapePattern } from "./fork-secret-shapes.mts";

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
   * `path` is the keys so far, or null once no position can match below it.
   */
  function walk<T>(value: T, path: string | null, rules: OwnerRules = T3_OWNER): T {
    if (typeof value === "string") return mask(value) as T;
    if (Array.isArray(value)) {
      let changed: unknown[] | null = null;
      value.forEach((item, index) => {
        const next = walk(item, path, rules);
        if (next !== item) (changed ??= [...value])[index] = next;
      });
      return (changed ?? value) as T;
    }
    if (value && typeof value === "object") {
      const item = value as Record<string, unknown>;
      if (path !== null && rules.positions.has(path) && isOwnerMessage(item)) return value;
      let changed: Record<string, unknown> | null = null;
      for (const [name, field] of Object.entries(item)) {
        const here = path === null ? null : path === "" ? name : `${path}.${name}`;
        const next = walk(field, here !== null && rules.prefixes.has(here) ? here : null, rules);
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
    return walk(value, "", LINKED_STREAM_OWNER);
  }
  /** A linked thread's read, the same. */
  function maskLinkedRead<T>(value: T): T {
    return walk(value, "", LINKED_READ_OWNER);
  }

  /**
   * A JSON text (a socket frame, a response body): as it came when nothing in it can be a secret, else parsed, masked on the decoded
   * strings and written again. The raw text is only a cheap filter (the beginnings of the shapes, the known values as JSON writes
   * them): JSON writes a newline as `\n`, which would hide the start of a token that follows it from the shapes themselves.
   */
  function maskJsonText(raw: string): string {
    if (!raw || !(SHAPE_PREFILTER.test(raw) || (knownRawTest?.test(raw) ?? false))) return raw;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return mask(raw); // not JSON after all: it is text
    }
    const masked = walk(parsed, "");
    return masked === parsed ? raw : JSON.stringify(masked);
  }

  return {
    mask,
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

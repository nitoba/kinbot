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
import { privateKeyBlockPattern, secretShapePattern } from "./fork-secret-shapes.mts";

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

/** A matcher for the known values; one of 6 or 7 characters only where no word character touches it ("secret1" is not inside "mysecret10"). */
const matcher = (values: string[]) =>
  values.length
    ? new RegExp(
        values
          .toSorted((a, b) => b.length - a.length)
          .map((value) =>
            value.length < 8 ? `(?<![\\p{L}\\p{N}_])${escapeRegex(value)}(?![\\p{L}\\p{N}_])` : escapeRegex(value),
          )
          .join("|"),
        "gu",
      )
    : null;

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
    knownText = matcher(known);
    // A raw frame holds the value as JSON writes it, so that form is looked for too (a quote or a backslash in a password).
    knownRaw = matcher([...new Set(known.flatMap((value) => [value, jsonForm(value)]))]);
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
   * `value` with the secrets in every string of it masked (objects and lists are copied only where something changed). With `owner`
   * the text of a message the person wrote themselves (`user_message`, `fromPerson`) is left as it is: it is theirs, and "Try again" and
   * Copy send it from what the page holds, which a mark would replace. A message another bot or a routine wrote is masked.
   */
  function walk<T>(value: T, owner: boolean): T {
    if (typeof value === "string") return mask(value) as T;
    if (Array.isArray(value)) {
      let changed: unknown[] | null = null;
      value.forEach((item, index) => {
        const next = walk(item, owner);
        if (next !== item) (changed ??= [...value])[index] = next;
      });
      return (changed ?? value) as T;
    }
    if (value && typeof value === "object") {
      const item = value as Record<string, unknown>;
      if (owner && item.type === "user_message" && fromPerson(item)) return value;
      let changed: Record<string, unknown> | null = null;
      for (const [name, field] of Object.entries(item)) {
        const next = walk(field, owner);
        if (next !== field) (changed ??= { ...item })[name] = next;
      }
      return (changed ?? value) as T;
    }
    return value;
  }
  function maskValue<T>(value: T): T {
    return walk(value, false);
  }

  /** A JSON text (a socket frame, a response body): as it came when it has no secret, else parsed, masked and written again. */
  function maskJsonText(raw: string): string {
    if (!raw || !(shapeCheck.test(raw) || (knownRawTest?.test(raw) ?? false))) return raw;
    try {
      return JSON.stringify(walk(JSON.parse(raw), true));
    } catch {
      // Not JSON after all: mask it as text, but never the key-block rule, which would take the rest of the text with it.
      let out = knownRaw ? raw.replace(knownRaw, (found) => markOf(found)) : raw;
      out = out.replace(shape, (found) => markOf(found));
      return out;
    }
  }

  return {
    mask,
    maskValue,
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

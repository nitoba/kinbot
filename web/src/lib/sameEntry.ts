import type { Entry } from "./transcript";

/**
 * Whether two builds of the same row would draw the same thing. The entries are rebuilt from the items on every
 * event, so identity is useless; their fields are the store's own objects, which stay the same when nothing
 * about the row changed. A list, and a card's answer, are made new each time: those compare by what they hold.
 */
export function sameEntry(a: Entry, b: Entry): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  const x = a as Record<string, unknown>,
    y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  if (keys.length !== Object.keys(y).length) return false;
  return keys.every((key) => Object.is(x[key], y[key]) || sameHeld(x[key], y[key], key === "answer"));
}

function sameHeld(a: unknown, b: unknown, record: boolean): boolean {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b) || (!Array.isArray(a) && !record)) return false;
  const x = a as Record<string, unknown>,
    y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((key) => Object.is(x[key], y[key]));
}

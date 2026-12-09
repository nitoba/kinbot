import type { Entry } from "./transcript";

/**
 * Whether two builds of the same row would draw the same thing. The entries are rebuilt from the items on every
 * event, so identity is useless; their fields are the store's own objects, which stay the same when nothing
 * about the row changed (an empty list, made new each time, is the one exception).
 */
export function sameEntry(a: Entry, b: Entry): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  const x = a as Record<string, unknown>,
    y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  if (keys.length !== Object.keys(y).length) return false;
  return keys.every(
    (key) =>
      Object.is(x[key], y[key]) ||
      (Array.isArray(x[key]) && Array.isArray(y[key]) && x[key].length === 0 && y[key].length === 0),
  );
}

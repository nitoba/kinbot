// The app hears whole objects again and again (a room read every 2 s, a thread per streamed word) of which almost nothing changed.
// These keep the object already on screen wherever the new one says the same, so only what changed is drawn.

const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

/** `next`, with every part that equals `previous`'s being `previous`'s own; the whole of `previous` when nothing changed. For JSON and maps of it. */
export function keepParts<T>(previous: unknown, next: T): T {
  if (Object.is(previous, next)) return next;
  if (previous instanceof Map && next instanceof Map) {
    const parts = new Map([...next].map(([key, one]) => [key, keepParts(previous.get(key), one)]));
    const same =
      previous.size === parts.size && [...parts].every(([key, one]) => previous.has(key) && previous.get(key) === one);
    return (same ? previous : parts) as T;
  }
  if (Array.isArray(previous) && Array.isArray(next)) {
    if (sameList(previous, next)) return previous as T;
    // A list that lost or gained its head still finds its entries, by id.
    const byId = new Map(previous.flatMap((one) => (plain(one) && typeof one.id === "string" ? [[one.id, one]] : [])));
    const parts = next.map((one, at) =>
      keepParts(plain(one) && typeof one.id === "string" ? byId.get(one.id) : previous[at], one),
    );
    return (sameList(previous, parts) ? previous : parts) as T;
  }
  if (!plain(previous) || !plain(next)) return next;
  const keys = Object.keys(next);
  const parts = Object.fromEntries(keys.map((key) => [key, keepParts(previous[key], next[key])]));
  return (sameFields(previous, parts) ? previous : parts) as T;
}

export const sameList = (a: readonly unknown[], b: readonly unknown[]) =>
  a === b || (a.length === b.length && a.every((one, at) => Object.is(one, b[at])));

/** The same fields holding the same values, in any order. */
export function sameFields(a: object, b: object): boolean {
  if (a === b) return true;
  const x = a as Record<string, unknown>,
    y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((key) => key in y && Object.is(x[key], y[key]));
}

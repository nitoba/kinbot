// What changes between two texts, line by line, in the order of the new one: what goes, what comes, and what only changed place.
export type LineChange = { op: "remove" | "add" | "move"; text: string };

type Line = { text: string; key: string };
/** A step whose number alone is another is the same step: what came before it is what changed. One moved in or out is another. */
const linesOf = (text: string): Line[] =>
  text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => ({ text: line, key: line.replace(/^(\s*)\d+\.\s+/u, "$1").trimEnd() }));

/** Which lines of each text are the same ones in the same order (the longest such run), by their places. */
function kept(old: Line[], next: Line[]): { old: Set<number>; next: Set<number> } {
  const length = Array.from({ length: old.length + 1 }, () => new Uint32Array(next.length + 1));
  for (let a = old.length - 1; a >= 0; a -= 1)
    for (let b = next.length - 1; b >= 0; b -= 1)
      length[a]![b] =
        old[a]!.key === next[b]!.key ? length[a + 1]![b + 1]! + 1 : Math.max(length[a + 1]![b]!, length[a]![b + 1]!);
  const same = { old: new Set<number>(), next: new Set<number>() };
  for (let a = 0, b = 0; a < old.length && b < next.length;) {
    if (old[a]!.key === next[b]!.key) {
      same.old.add(a++);
      same.next.add(b++);
    } else if (length[a + 1]![b]! >= length[a]![b + 1]!) a += 1;
    else b += 1;
  }
  return same;
}

const staysBefore = (at: number, stays: Set<number>) => [...stays].filter((one) => one < at).length;

export function lineChanges(before: string, after: string): LineChange[] {
  const [old, next] = [linesOf(before), linesOf(after)];
  const same = kept(old, next);
  const gone = old.flatMap((line, at) => (same.old.has(at) ? [] : [{ ...line, at }]));
  const come = next.flatMap((line, at) => (same.next.has(at) ? [] : [{ ...line, at }]));
  // In both, and not in the same order: it changed place, and is said once, where it is now.
  const moved = new Set<number>();
  for (const line of come) {
    const from = gone.findIndex((one) => one.key === line.key);
    if (from < 0) continue;
    gone.splice(from, 1);
    moved.add(line.at);
  }
  // Each line that goes is said where it was: after the same number of lines that stay.
  return [
    ...gone.map((line) => ({
      op: "remove" as const,
      text: line.text,
      by: [staysBefore(line.at, same.old), 0, line.at],
    })),
    ...come.map((line) => ({
      op: moved.has(line.at) ? ("move" as const) : ("add" as const),
      text: line.text,
      by: [staysBefore(line.at, same.next), 1, line.at],
    })),
  ]
    .toSorted((a, b) => a.by[0]! - b.by[0]! || a.by[1]! - b.by[1]! || a.by[2]! - b.by[2]!)
    .map(({ op, text }) => ({ op, text }));
}

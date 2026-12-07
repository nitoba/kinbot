// Which T3 Code versions a Kinbot release works with. The range travels in the release's own package.json
// (`kinbot.t3`: `min` inclusive, `before` exclusive), so a release says what it was built against, and the updater
// reads it from the unpacked folder before it switches anything. A release with no range, or a T3 whose version is
// unknown, is not held back: only a version we can read and know to be outside the range defers an update.
import { readFileSync } from "node:fs";
import path from "node:path";

export type T3Range = { min: string; before: string };
export type T3Check = { ok: true } | { ok: false; reason: string };

const CORE = /^v?(\d+)\.(\d+)\.(\d+)/;
/** The numbers of a version, without its prerelease: T3's nightly 0.2.0-nightly.1 is the 0.2.0 line. */
function core(version: string): [number, number, number] | null {
  const m = CORE.exec(String(version).trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
const compare = (a: [number, number, number], b: [number, number, number]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** The range in `dir`'s package.json, or null when the release declares none (or it isn't readable). */
export function readT3Range(dir: string): T3Range | null {
  try {
    const t3 = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"))?.kinbot?.t3;
    return t3 && core(t3.min) && core(t3.before) ? { min: String(t3.min), before: String(t3.before) } : null;
  } catch {
    return null;
  }
}

/** Is `t3` inside `range`? Unknown on either side is a yes: we only hold back what we know won't work. */
export function checkT3(range: T3Range | null, t3: string | null | undefined, release: string): T3Check {
  if (!range || !t3) return { ok: true };
  const have = core(t3),
    min = core(range.min),
    before = core(range.before);
  if (!have || !min || !before) return { ok: true };
  if (compare(have, min) < 0)
    return {
      ok: false,
      reason: `v${release} needs T3 Code ${range.min} or newer, and this is ${t3}. Update T3 Code first.`,
    };
  if (compare(have, before) >= 0)
    return {
      ok: false,
      reason: `v${release} was built for T3 Code before ${range.before}, and this is ${t3}. Kinbot waits for a release that supports it.`,
    };
  return { ok: true };
}

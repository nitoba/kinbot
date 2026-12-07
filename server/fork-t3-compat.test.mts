import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkT3, readT3Range } from "./fork-t3-compat.mts";

const range = { min: "0.1.6", before: "0.2.0" };

test("a T3 inside the range passes, a nightly of it too", () => {
  assert.deepEqual(checkT3(range, "0.1.6", "1.2.0"), { ok: true });
  assert.deepEqual(checkT3(range, "0.1.14-nightly.20261203.5651", "1.2.0"), { ok: true });
});

test("a T3 below the minimum or from the first version it wasn't built for is out", () => {
  const old = checkT3(range, "0.1.5", "1.2.0");
  assert.ok(!old.ok && /needs T3 Code 0\.1\.6 or newer, and this is 0\.1\.5/.test(old.reason));
  const next = checkT3(range, "0.2.0", "1.2.0");
  assert.ok(!next.ok && /before 0\.2\.0, and this is 0\.2\.0/.test(next.reason));
  // A nightly of the next line is already that line.
  assert.ok(!checkT3(range, "0.2.0-nightly.20270101.1", "1.2.0").ok);
});

test("what isn't known holds nothing back: no range, no T3 version, or a version that isn't one", () => {
  assert.deepEqual(checkT3(null, "9.9.9", "1.2.0"), { ok: true });
  assert.deepEqual(checkT3(range, null, "1.2.0"), { ok: true });
  assert.deepEqual(checkT3(range, "dev", "1.2.0"), { ok: true });
});

test("the range is read from the release's package.json, and only when it is well formed", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tb-compat-"));
  assert.equal(readT3Range(dir), null);
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ kinbot: { t3: range } }));
  assert.deepEqual(readT3Range(dir), range);
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ kinbot: { t3: { min: "soon", before: "0.2.0" } } }));
  assert.equal(readT3Range(dir), null);
});

test("the repository declares the range pack-release ships in every release", () => {
  const repo = path.resolve(import.meta.dirname, "..");
  assert.deepEqual(readT3Range(repo), range);
});

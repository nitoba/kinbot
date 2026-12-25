// "See the change" of a skill a bot would improve (#413): what goes, what comes, and what only changed place.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { lineChanges } from "../src/lib/kinbot/lineChanges.ts";

const steps = (...lines: string[]) => lines.map((line, at) => `${at + 1}. ${line}`).join("\n");
const said = (before: string, after: string) => lineChanges(before, after).map(({ op, text }) => `${op} ${text}`);

test("a line that only changed place is said once, where it is now", () => {
  assert.deepEqual(said("# A\nopen\ncheck\nsend", "# A\ncheck\nsend\nopen"), ["move open"]);
  assert.deepEqual(said(steps("Open", "Check", "Send"), steps("Check", "Send", "Open")), ["move 3. Open"]);
});

test("a step whose number alone changed isn't a change, and nothing changed is nothing", () => {
  assert.deepEqual(said(steps("Open", "Send"), steps("Open", "Check", "Send")), ["add 2. Check"]);
  assert.deepEqual(said(steps("Open", "Check", "Send"), steps("Open", "Send")), ["remove 2. Check"]);
  assert.deepEqual(said("a\n\nb\n", "a\nb"), []);
  assert.deepEqual(said("- a\n- b", "- a\n  - b"), ["remove - b", "add   - b"], "under the one before now");
});

test("what goes is beside what comes in its place, in the order of the text", () => {
  assert.deepEqual(said("a\nold\nb\nlast", "a\nnew\nb\nend\nlast"), ["remove old", "add new", "add end"]);
  // Everything of both texts is accounted for: what stays, what moved, what came.
  const all = lineChanges("x\na\nb", "b\nnew\na\nx");
  assert.deepEqual(all.map(({ op }) => op).toSorted(), ["add", "move", "move"]);
});

test("a line written twice is gone once when one of the two goes", () => {
  assert.deepEqual(said("a\nb\na", "a\nb"), ["remove a"]);
  assert.deepEqual(said("a\nb", "a\nb\na"), ["add a"]);
});

test("a line that is only further in is seen further in, and a long one still wraps", () => {
  const css = readFileSync(new URL("../src/skill-offer.css", import.meta.url), "utf8");
  const rule = /\.kin-learn-diff :is\(ins, del, p\) \{([^}]*)\}/u.exec(css)![1]!;
  assert.match(rule, /white-space: pre-wrap/);
  assert.match(rule, /overflow-wrap: anywhere/);
});

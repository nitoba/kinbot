// A rule that ends in "anything" and depends on what is elsewhere makes the browser style the whole page again: with
// `.row:has(.field) > *` a key typed in any field took 80 ms on a slow phone, with `> * + *` so did a message added to a
// conversation. Say it with an attribute or a class where the markup is made, or with a property the parent passes on
// (`--kf-end-fills` in finish.css).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "../src");

/** The text of `css` cut at every `at` that isn't inside brackets. */
function split(css: string, at: RegExp): string[] {
  const parts = [""];
  let depth = 0;
  for (const letter of css) {
    if ("([".includes(letter)) depth++;
    if (")]".includes(letter)) depth--;
    if (!depth && at.test(letter)) parts.push("");
    else parts[parts.length - 1] += letter;
  }
  return parts;
}
const FUNCTION = /:[\w-]+\((?:[^()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*\)/g;

/** Whether a part of a selector (`.row:not(.x)`) says nothing of which elements it is for. */
function anything(part: string): boolean {
  const choice = /:(?:is|where)\((.*)\)/s.exec(part)?.[1];
  if (choice && !split(choice, /,/).some((one) => anything(split(one.trim(), /[\s>+~]/).at(-1)!))) return false;
  return !/[\w.#[]/.test(part.replace(FUNCTION, "").replace(/::?[\w-]+/g, ""));
}

function reaches(selector: string): boolean {
  const tight = selector.replace(/\s*([>+~])\s*/g, "$1").trim();
  const subject = split(tight, /[\s>+~]/).at(-1)!;
  if (!anything(subject)) return false;
  const before = tight.slice(0, -subject.length);
  return /[+~]$/.test(before) || before.includes(":has(") || (!before && subject.includes(":has("));
}

function selectors(css: string): string[] {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, "");
  return [...plain.matchAll(/([^{};]+)\{/g)]
    .map((found) => found[1].trim())
    .filter((found) => !found.startsWith("@"))
    .flatMap((found) => split(found, /,/).map((one) => one.trim().replace(/\s+/g, " ")));
}

test("the check knows a rule that reaches the whole page from one that doesn't", () => {
  for (const bad of [
    ".row:has(> .end :is(.a, textarea)) > .end > *",
    ".tab:has(> .whom > button) > :not(.whom, .stop)",
    ":has(> .card)",
    ".list > * + *",
    ".hint:not([data-open]) + *",
  ])
    assert.ok(reaches(bad), bad);
  for (const fine of [
    ".end > *",
    ".row:has(> .end) > .end",
    ".panel:has(> .card)",
    ".tab:has(button) > :is(.a, .b)",
    ".list > .item + .item",
  ])
    assert.ok(!reaches(fine), fine);
});

/** Being rewritten in the change that makes long conversations scroll lightly; take a file off as its rules go. */
const WAITING = new Set(["components/projects.css", "details.css", "home.css", "pages.css", "whats-new.css"]);

/** What a dialog's field holds: its label and hint never come or go while a conversation is on the page. */
const SMALL = new Set([".dlg-field > :is(.dlg-label, .dlg-hint) + :not(.dlg-hint, .dlg-label)"]);

test("no rule ends in anything after a :has() or a sibling", () => {
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".css"));
  assert.ok(files.length > 50);
  const found = files
    .filter((file) => !WAITING.has(file))
    .flatMap((file) =>
      selectors(readFileSync(path.join(root, file), "utf8"))
        .filter((selector) => !SMALL.has(selector) && reaches(selector))
        .map((selector) => `${file}: ${selector}`),
    );
  assert.deepEqual(found, []);
});

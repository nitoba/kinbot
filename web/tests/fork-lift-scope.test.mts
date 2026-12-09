// fork (#184): two things share the "lift" name. `.kin-lift` is the Home cards' hover lift (fork-lists.css); the chat
// sheet's long-press menu sits in `.kin-lift-layer`, which covers the screen. happy-dom runs no CSS, so the
// stylesheets are read as text: a fixed, full-screen rule on `.kin-lift` itself would cover the page with the cards.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const read = (path: string) => readFileSync(src + path, "utf8");
const sheets = readdirSync(src).filter((name) => /^fork.*\.css$/.test(name));

/** Every rule (selector, declarations) in the sheet, with comments and @media wrappers dropped. */
function rules(css: string): { selector: string; body: string }[] {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{/g, "");
  return [...stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: match[1].replace(/\s+/g, " ").trim(),
    body: match[2].replace(/\s+/g, " ").trim(),
  }));
}

/** True when a selector in the list styles an element by the bare `.kin-lift` class (not -layer, -row or -scrim). */
const targetsCard = (selector: string) =>
  selector.split(",").some((one) => /\.kin-lift(?![\w-])/.test(one.trim().split(" ").pop()!));

test("no stylesheet pins a .kin-lift card in place or stretches it over the screen", () => {
  assert.ok(sheets.includes("fork-lists.css") && sheets.includes("fork.css"));
  for (const sheet of sheets) {
    for (const { selector, body } of rules(read(sheet))) {
      if (!targetsCard(selector)) continue;
      assert.doesNotMatch(
        body,
        /position:\s*(fixed|absolute)/,
        `${sheet}: ${selector} must not take a card out of the flow`,
      );
      assert.doesNotMatch(body, /(^|;\s*)inset:/, `${sheet}: ${selector} must not stretch a card`);
      assert.doesNotMatch(body, /z-index:/, `${sheet}: ${selector} must not raise a card over the page`);
    }
  }
});

test("the long-press menu's layer keeps the full-screen cover under its own class", () => {
  const layer = rules(read("fork.css")).find((rule) => rule.selector === ".kin-lift-layer");
  assert.ok(layer, "fork.css has a .kin-lift-layer rule");
  assert.match(layer.body, /position: fixed/);
  assert.match(layer.body, /inset: 0/);
  const menu = read("components/fork/SheetMenu.tsx");
  assert.match(menu, /className="kin-lift-layer"/, "SheetMenu's root is the layer");
  assert.doesNotMatch(menu, /className="kin-lift"/, "SheetMenu's root is not a card");
});

test("the Home cards keep their hover lift, and reduced motion keeps them still", () => {
  const lists = rules(read("fork-lists.css"));
  const card = lists.find((rule) => rule.selector === ".kin-lift");
  assert.ok(card);
  assert.match(card.body, /transition:[^;]*translate/);
  assert.ok(lists.some((rule) => rule.selector === ".kin-lift:hover" && /translate: 0 -2px/.test(rule.body)));
  assert.ok(lists.some((rule) => rule.selector === ".kin-lift:hover" && /translate: none/.test(rule.body)));
  assert.match(read("components/fork/HomeParts.tsx"), /"kin-lift /, "the Home cards still lift");
});

test("the lifted row and its scrim fade in when motion is reduced", () => {
  const fork = read("fork.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const reduced = [...fork.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g)]
    .map((match) => match[1])
    .join("\n");
  assert.match(reduced, /\.kin-lift-scrim,\s*\.kin-lift-row \{\s*animation: kin-sheet-fade/);
});

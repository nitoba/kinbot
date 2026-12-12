// The collapsed sidebar's hover card (BotPeek) wears classes of its own: `kin-peek`, `kin-peek-head`, `kin-peek-body`…
// In 0.4.0 the composer's bot was drawn with the same names, and composer.css (outside the layers, so it wins over the
// card's `fixed`) made the card `position: absolute` with a `bottom`, no pointer and a disc in its body: hovering a bot
// showed a line about 2 px tall. happy-dom runs no CSS, so the stylesheets are read as text: only the card's own sheets
// may name its classes.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const read = (path: string) => readFileSync(join(src, path), "utf8");

/** The card's sheets: its frame (pages.css), its rows (sidebar.css), its entrance (motion.css). */
const OWN = new Set(["pages.css", "sidebar.css", "motion.css"]);

const sheets = (dir = ""): string[] =>
  readdirSync(join(src, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sheets(path);
    return entry.name.endsWith(".css") ? [path] : [];
  });

/** The class names a component's markup gives the card (`kin-peek…` in its className strings). */
const cardClasses = () => {
  const names = new Set<string>();
  for (const file of ["components/kinbot/BotPeek.tsx", "components/kinbot/PeekParts.tsx"]) {
    for (const match of read(file).matchAll(/className=(?:"([^"]*)"|\{[^}]*?"([^"]*)")/g)) {
      for (const name of (match[1] ?? match[2] ?? "").split(/\s+/)) if (name.startsWith("kin-peek")) names.add(name);
    }
  }
  return names;
};

/** Every selector of a sheet, comments out. */
const selectors = (css: string) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{/g)].map((match) =>
    match[1]!.replace(/\s+/g, " ").trim(),
  );

test("the hover card's classes are styled only by the card's own sheets", () => {
  const names = cardClasses();
  for (const name of ["kin-peek", "kin-peek-card", "kin-peek-head", "kin-peek-body"]) {
    assert.ok(names.has(name), `the card wears ${name}`);
  }
  const strays: string[] = [];
  for (const sheet of sheets()) {
    if (OWN.has(sheet)) continue;
    for (const selector of selectors(read(sheet))) {
      for (const name of names) {
        if (new RegExp(`\\.${name}(?![\\w-])`).test(selector)) strays.push(`${sheet}: ${selector}`);
      }
    }
  }
  assert.deepEqual(strays, [], "another piece's rule reaches the hover card");
});

test("in its own sheets nothing takes the card out of its fixed place or away from the pointer", () => {
  for (const sheet of OWN) {
    const css = read(sheet).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = match[1]!.replace(/\s+/g, " ").trim();
      if (!/\.kin-peek(-card|-body)?(?![\w-])/.test(selector)) continue;
      assert.doesNotMatch(match[2]!, /(^|;|\s)(position|bottom|height|pointer-events)\s*:/, `${sheet}: ${selector}`);
    }
  }
});

test("the composer's bot has names of its own", () => {
  const composer = selectors(read("composer.css")).join("\n");
  assert.match(composer, /\.kin-cmp-peek\b/);
  assert.match(read("components/kinbot/composer/ComposerBots.tsx"), /className="kin-cmp-peek"/);
});

// fork: Kinbot's own palette is the default, and it is the design board's graphite, not pure black. happy-dom runs no CSS,
// so the stylesheet is read as text: what the test pins is the sampled colours of "08 · Inset shell · Home".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");
const css = read("src/index.css");
const themes = read("src/lib/themes.ts");

/** The declarations of the rule whose selector is exactly `selector`. */
const block = (selector: string) => {
  const start = css.indexOf(`${selector} {`);
  assert.notEqual(start, -1, selector);
  return css.slice(start, css.indexOf("}", start));
};

test("Kinbot is the default palette and the first one offered; AMOLED stays available", () => {
  assert.match(themes, /DEFAULT_PALETTE: Palette = "kinbot"/);
  assert.match(
    themes,
    /PALETTES[^=]*= \[\s*\{ id: "kinbot", label: "Kinbot", dark: \["#0b0c0e"[^\n]*light: \["#f0f0f3"/,
  );
  assert.match(themes, /\{ id: "amoled", label: "AMOLED"/);
});

test("dark: frame and sidebar #0B0C0E, the inset container #111113, cards #18191B", () => {
  const dark = block('.dark[data-palette="kinbot"]');
  assert.match(dark, /--bg-app: #0b0c0e/);
  assert.match(dark, /--bg-sidebar: #0b0c0e/);
  assert.match(dark, /--bg-chat: #111113/);
  assert.match(dark, /--bg-card: #18191b/);
  assert.doesNotMatch(dark, /#000000\b/, "no pure black surface");
});

test("light: a neutral grey frame and sidebar #F0F0F3 (no violet), content #FCFCFD, cards white", () => {
  const light = block(':root[data-palette="kinbot"]');
  assert.match(light, /--bg-sidebar: #f0f0f3/);
  assert.match(light, /--bg-chat: #fcfcfd/);
  assert.match(light, /--bg-card: #ffffff/);
});

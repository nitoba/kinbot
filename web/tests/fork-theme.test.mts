// fork: Kinbot's theme utilities (bg-fill-1, text-warn-text, …) are built from fork's @theme, beside Threebot's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { buildOnce } from "./support.mts";

const web = fileURLToPath(new URL("../", import.meta.url));
const main = readFileSync(`${web}src/main.tsx`, "utf8");
// The stylesheets exactly as the app imports them, in its order, compiled by the app's Tailwind plugin.
const sheets = [...main.matchAll(/^import "(\.\/[^"]+\.css)";/gm)].map(([, path]) => `${web}src/${path.slice(2)}`);
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  root: web,
  plugins: [
    tailwindcss(),
    {
      name: "fork-theme-test-entry",
      resolveId: (id) => (id === "virtual:fork-theme-test" ? "\0fork-theme-test" : undefined),
      load: (id) =>
        id === "\0fork-theme-test" ? sheets.map((path) => `import ${JSON.stringify(path)};`).join("\n") : undefined,
    },
  ],
  build: { write: false, rollupOptions: { input: "virtual:fork-theme-test" } },
});
const css = bundle.output
  .filter((file) => file.type === "asset" && file.fileName.endsWith(".css"))
  .map((file) => (file.type === "asset" ? String(file.source) : ""))
  .join("\n");

test("the app's stylesheets include fork.css", () => {
  assert.ok(sheets.some((path) => path.endsWith("/fork.css")));
});

test("fork's theme colours become Tailwind utilities", () => {
  for (const [utility, token] of [
    ["bg-fill-1", "--fill-1"],
    ["bg-warn-bg", "--warn-bg"],
    ["text-warn-text", "--warn-text"],
    ["bg-bot-bg", "--bot-bg"],
    ["text-text-subtle", "--text-subtle"],
  ])
    // assert.ok, not assert.match: a failure would print the whole stylesheet.
    assert.ok(new RegExp(`\\.${utility}(?:,[^{]*)?\\{[^}]*var\\(${token}\\)`).test(css), `.${utility} is built`); // fork: the minifier may join it with an opacity variant (`.bg-warn-bg,.bg-warn-bg\\/40{…}`)
  assert.ok(!css.includes("@theme"), "no @theme block reaches the browser unprocessed");
});

test("Kinbot's fonts still win over Threebot's", () => {
  assert.ok(css.includes('--font-sans:"Geist Variable"'));
  assert.ok(css.includes('--font-mono:"Geist Mono Variable"'));
  // fork's .font-sans/.font-mono come after Threebot's literal ones in the utilities layer.
  const sans = [...css.matchAll(/\.font-sans\{font-family:([^}]*)\}/g)].map(([, value]) => value);
  assert.equal(sans.at(-1), "var(--font-sans)");
  const mono = [...css.matchAll(/\.font-mono\{font-family:([^}]*)\}/g)].map(([, value]) => value);
  assert.equal(mono.at(-1), "var(--font-mono)");
});

test("names and titles get the display face", () => {
  const families = [...css.matchAll(/\.font-display\{[^}]*font-family:([^;}]*)/g)].map(([, value]) => value);
  assert.ok(
    families.some((value) => value.includes("Bricolage Grotesque Variable")),
    "the theme builds .font-display",
  );
  // An unlayered rule beats the utilities layer: it must not point at a variable the inline theme never defines.
  assert.ok(!families.includes("var(--font-display)"), families.join(" | "));
});

test("a bot surface derives its own colour tokens", () => {
  // A custom property resolves where it is declared: --bot set on :root alone stays the accent on every
  // element, whatever --bot-fill a surface sets. Each surface must declare the derived tokens itself.
  const rules = [...css.matchAll(/([^{}]*\[style\*=["']?--bot-fill["']?\][^{}]*)\{([^}]*)\}/g)];
  const declared = rules.flatMap(([, , body]) => [...body.matchAll(/(--bot[\w-]*):/g)].map(([, name]) => name));
  for (const token of ["--bot", "--bot-text", "--bot-bg", "--bot-ring"])
    assert.ok(declared.includes(token), `${token} is declared on a bot surface`);
});

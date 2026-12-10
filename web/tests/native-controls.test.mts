// a guard against the browser's own controls coming back into the app. The app has one designed component for
// each kind of control (components/kinbot/Checkbox, Select, Slider, NumberField, DateField, Suggest, FileButton and the
// `kin-disclosure` class for <details>); this reads every source file under web/src and fails on a raw
// <select>, <datalist>, checkbox, radio, range, number, date, time or colour input, a <progress> or <meter>, a file field
// that shows, a <details> with the browser's triangle, or a style that tints a native control (`accent-color`).
// docs/design/native-controls-audit.md says why each one is what it is.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
const files = walk(src);
const tsx = files.filter((file) => file.endsWith(".tsx"));
const styles = files.filter((file) => file.endsWith(".css"));
const name = (file: string) => relative(src, file).replaceAll("\\", "/");

/** The files that are the primitives: the only place a raw native input of their kind is allowed. */
const PRIMITIVES = new Set([
  "components/kinbot/Checkbox.tsx",
  "components/kinbot/Slider.tsx",
  "components/kinbot/NumberField.tsx",
  "components/kinbot/FileButton.tsx",
  "components/kinbot/Suggest.tsx", // type="text" + role="combobox"
]);

/** Every opening tag of `element` in a source: from `<element` to the `>` that closes it, braces and quotes respected. */
function tags(source: string, element: string): Array<{ text: string; line: number }> {
  const found: Array<{ text: string; line: number }> = [];
  const open = new RegExp(`<${element}(?=[\\s/>])`, "g");
  for (let match = open.exec(source); match; match = open.exec(source)) {
    let depth = 0;
    let quote = "";
    let end = match.index;
    for (; end < source.length; end++) {
      const char = source[end];
      if (quote) {
        if (char === quote) quote = "";
      } else if (char === '"' || char === "'" || char === "`") quote = char;
      else if (char === "{") depth++;
      else if (char === "}") depth--;
      else if (char === ">" && depth === 0) break;
    }
    found.push({ text: source.slice(match.index, end + 1), line: source.slice(0, match.index).split("\n").length });
  }
  return found;
}

/** The source with its comments blanked out (line numbers kept), so prose that names `<select>` is not a use of it. */
const blank = (code: string) =>
  code
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
    .replace(/(^|\s)\/\/.*$/gm, (comment) => comment.replace(/[^\n]/g, " "));
const sources = tsx.map((file) => ({ file: name(file), code: blank(readFileSync(file, "utf8")) }));
const NATIVE_TYPES =
  /type=(?:\{[^}]*)?["'`](checkbox|radio|range|number|date|time|datetime-local|month|week|color)["'`]/;

test("no <select>, <datalist>, <progress> or <meter> outside a test: Select and Suggest are the app's", () => {
  for (const { file, code } of sources) {
    for (const element of ["select", "datalist", "optgroup", "progress", "meter"]) {
      for (const tag of tags(code, element))
        assert.fail(`${file}:${tag.line} uses a native <${element}>; use components/kinbot/Select or Suggest`);
    }
  }
});

test("no checkbox, radio, range, number, date, time or colour input outside its primitive", () => {
  for (const { file, code } of sources) {
    if (PRIMITIVES.has(file)) continue;
    for (const tag of tags(code, "input")) {
      const kind = NATIVE_TYPES.exec(tag.text)?.[1];
      if (!kind) continue;
      // A radio hidden under a drawn swatch or avatar (ProfileManager) is the control's own invisible hit area.
      if (kind === "radio" && /opacity-0/.test(tag.text) && /\bpeer\b/.test(tag.text)) continue;
      assert.fail(
        `${file}:${tag.line} draws a native type="${kind}" input; use Checkbox, Radio, Slider, NumberField or DateField`,
      );
    }
    assert.ok(!/\bshowPicker\b/.test(code), `${file} opens the browser's own picker`);
  }
});

test("a file field never shows: it is hidden and a button of ours opens it", () => {
  for (const { file, code } of sources) {
    for (const tag of tags(code, "input")) {
      if (!/type=["']file["']/.test(tag.text)) continue;
      assert.match(tag.text, /\bhidden\b|className="hidden"/, `${file}:${tag.line} shows the browser's file field`);
    }
  }
});

test("a <details> has the app's chevron: `kin-disclosure`, or a summary that draws its own", () => {
  // Chevrons in AutomatedCard.css, avatar-editor.css, ReleaseNotes and (the first run's two) onboarding.css.
  const OWN = ["automated-details", "avatar-import", "release-changelog", "kin-ob-others", "kin-ob-recap"];
  for (const { file, code } of sources) {
    for (const tag of tags(code, "details")) {
      if (/kin-disclosure/.test(tag.text) || OWN.some((own) => tag.text.includes(own))) continue;
      const after = code.slice(
        code.indexOf(tag.text) + tag.text.length,
        code.indexOf(tag.text) + tag.text.length + 400,
      );
      const summary = /<summary[^>]*>/.exec(after)?.[0] ?? "";
      assert.ok(
        (/list-none/.test(summary) && /webkit-details-marker/.test(summary)) || /group/.test(tag.text),
        `${file}:${tag.line} has a <details> with the browser's triangle; add the kin-disclosure class`,
      );
    }
  }
});

test("no style tints or half-resets a native control", () => {
  for (const file of [...styles, ...tsx]) {
    const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(!/accent-color\s*:/.test(code), `${name(file)} tints a native control with accent-color`);
    assert.ok(
      !/(?<![\w-])accent-(?:\[|accent|fg|bot|primary|pill|danger|success)/.test(code),
      `${name(file)} uses an accent-* utility, which tints a native control`,
    );
    assert.ok(
      !/::-webkit-calendar-picker-indicator|::-webkit-datetime-edit|::-webkit-color-swatch/.test(code),
      `${name(file)} styles a native date or colour picker`,
    );
  }
});

test("the browser's own search clear button and password reveal are hidden once, for every field", () => {
  const css = readFileSync(join(src, "controls.css"), "utf8");
  assert.match(css, /input\[type="search"\]::-webkit-search-cancel-button/);
  assert.match(css, /input\[type="password"\]::-ms-reveal/);
});

test("the guard finds what it is meant to: its own tag reader sees a multi-line input", () => {
  const sample = `<input\n  type="checkbox"\n  onChange={(e) => set(e.target.checked > 1)}\n/>`;
  const [only] = tags(sample, "input");
  assert.ok(only && NATIVE_TYPES.test(only.text) && only.text.endsWith("/>"));
  assert.ok(tags("<inputs />", "input").length === 0);
  assert.ok(tags(`<select value="a">x</select>`, "select").length === 1);
});

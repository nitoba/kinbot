// fork: the Browser view's motion contract (#119, "Motion · the cursor tells the story"). happy-dom runs no CSS, so the
// stylesheet is read as text: what is pinned is the storyboard's timings and that every animation sits behind
// `prefers-reduced-motion: no-preference`, so reduced motion makes the cursor jump and nothing slide.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");
const css = read("src/fork-browser.css").replace(/\/\*[\s\S]*?\*\//g, "");
/** The same, on one line, so a rule reads the same however the formatter wraps it. */
const flat = css.replace(/\s+/g, " ");

/** The stylesheet without its `@media (prefers-reduced-motion: no-preference)` blocks and its @keyframes. */
function withoutMotion(source: string): string {
  let out = "";
  for (let at = 0; at < source.length;) {
    const next = source.slice(at).search(/@media \(prefers-reduced-motion: no-preference\)|@keyframes [\w-]+/);
    if (next < 0) return out + source.slice(at);
    out += source.slice(at, at + next);
    let depth = 0;
    let end = at + next;
    for (; end < source.length; end++) {
      if (source[end] === "{") depth++;
      else if (source[end] === "}" && --depth === 0) break;
    }
    at = end + 1;
  }
  return out;
}

test("every animation is inside a no-preference block, so reduced motion gets none", () => {
  const still = withoutMotion(css);
  assert.doesNotMatch(still, /\banimation(-name)?\s*:/, "an animation outside prefers-reduced-motion: no-preference");
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)/);
});

test("the storyboard's timings: the cursor glides 160 ms, the card arrives in 220, the line 180, place 260", () => {
  assert.match(flat, /\.kin-cursor \{[^}]*transition: transform 160ms linear/);
  assert.match(flat, /\.kin-bv-cardwrap > \.kin-browser \{ ?animation: kin-bv-arrive 220ms/);
  assert.match(flat, /\.kin-bv-line-text \{ ?animation: kin-bv-line 180ms/);
  assert.match(flat, /animation: kin-bv-place 260ms/);
  // The frame turns accent with a glow in --motion-panel-in (240 ms, 0 s under reduced motion).
  assert.match(flat, /\.kin-bv-frame \{[^}]*transition:[^}]*var\(--motion-panel-in\)/);
  // The off-screen blur takes the same variable.
  assert.match(flat, /\.kin-screen\[data-paused\] \.kin-screen-picture \{ ?filter: blur\(3px\)/);
});

test("under reduced motion the cursor jumps and the click ring shows without pulsing", () => {
  assert.match(flat, /@media \(prefers-reduced-motion: reduce\) \{ \.kin-cursor \{ ?transition: none/);
  assert.match(flat, /\.kin-cursor-ring \{ ?opacity: 0\.9/);
});

test("the Browser view's files hold no spinner, no native select and no bare <details>", () => {
  const dir = fileURLToPath(new URL("../src/components/fork/", import.meta.url));
  for (const file of readdirSync(dir).filter((name) => /^Browser|^useBrowser/.test(name))) {
    const source = readFileSync(dir + file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|\s)\/\/.*$/gm, "");
    assert.doesNotMatch(source, /\bSpinner\b/, `${file} uses a spinner`);
    assert.doesNotMatch(source, /<select[\s>]|<details[\s>]/, `${file} uses a native select or details`);
  }
});

test("the stylesheet is loaded, formatted with the fork's code and kept LF", () => {
  assert.match(read("src/fork.css"), /@import "\.\/fork-browser\.css";/);
  assert.match(read("../tools/fork-quality.mts"), /"web\/src\/fork-browser\.css"/);
  assert.match(read("../.gitattributes"), /web\/src\/fork-browser\.css text eol=lf/);
});

test("the chrome is themed with the app: no token is redefined, and the only hex is the picture's letterbox", () => {
  const body = css;
  assert.doesNotMatch(
    body,
    /--(bg-chat|fg|fg-muted|border|line|muted|fill-1|fill-2|success|warn|danger|success-bg|warn-bg|danger-bg)\s*:/,
    "an app token is redefined",
  );
  const hex = [...body.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((match) => match[0]);
  assert.deepEqual(hex, ["#000"], "only the letterbox is a hex");
  assert.doesNotMatch(body, /\brgba?\(\s*255 255 255/, "no raw white tints");
});

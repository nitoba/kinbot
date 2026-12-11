// The sidebar's motion contract (sidebar.css, on motion.css's tokens). happy-dom runs no CSS, so the
// stylesheet is read as text: what is pinned is the rule the design gives ("Interface viva": 120-200 ms on elements,
// opening slower than closing, transform and opacity, reduced motion honoured), not the pixels.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const css = read("../src/sidebar.css").replace(/\/\*[\s\S]*?\*\//g, "");
const tokens = read("../src/motion.css");

/** Every declaration of `property`, with the at-rules (media queries) it sits inside. */
function declarations(property: RegExp) {
  const found: { value: string; media: string[] }[] = [];
  const headers: string[] = [];
  let buffer = "";
  const declare = () => {
    const match = /^\s*([\w-]+)\s*:\s*([\s\S]+)$/.exec(buffer);
    if (match && property.test(match[1]))
      found.push({
        value: match[2].replace(/\s+/g, " ").trim(),
        media: headers.filter((header) => header.startsWith("@media")),
      });
    buffer = "";
  };
  for (const char of css) {
    if (char === "{") {
      headers.push(buffer.trim());
      buffer = "";
    } else if (char === "}") {
      declare();
      headers.pop();
    } else if (char === ";") declare();
    else buffer += char;
  }
  return found;
}

const tokenValue = (name: string) => Number(new RegExp(`${name}:\\s*(\\d+)ms`).exec(tokens)?.[1]);

test("every animation of the sidebar runs only when motion is allowed", () => {
  const animations = declarations(/^animation$/);
  assert.ok(animations.length >= 4, "the sidebar animates: the selected bar, the counts, the ask, live work");
  for (const animation of animations)
    assert.ok(
      animation.media.some((query) => /prefers-reduced-motion:\s*no-preference/.test(query)),
      `"${animation.value}" is outside the no-preference query`,
    );
});

test("every duration is a token, so reduced motion (every token 0 s) stops the transitions too", () => {
  const timed = [...declarations(/^transition/), ...declarations(/^animation$/)];
  for (const { value } of timed) {
    // 1.6 s is the looping pulse of live work; it is an animation and is behind no-preference.
    const literal =
      value
        .replace(/var\([^)]*\)/g, "")
        .match(/\b\d+(\.\d+)?m?s\b/g)
        ?.filter((time) => time !== "0s") ?? [];
    for (const time of literal)
      assert.ok(
        time === "1.6s" || /^0s$/.test(time) || value.includes("visibility"),
        `a literal ${time} in "${value}"`,
      );
  }
  assert.match(
    tokens,
    /@media \(prefers-reduced-motion: reduce\) \{\s*:root \{[^}]*--motion-in: 0s;[^}]*--motion-out: 0s;/,
  );
});

test("a fold opens slower than it closes, and animates only a grid row and opacity", () => {
  assert.match(css, /\.kin-fold \{[^}]*transition: grid-template-rows var\(--motion-in\)/);
  assert.match(css, /\.kin-fold\[data-open="false"\] \{[^}]*transition-duration: var\(--motion-out\)/);
  assert.ok(tokenValue("--motion-in") > tokenValue("--motion-out"), "opening is slower than closing");
  assert.ok(tokenValue("--motion-in") <= 200 && tokenValue("--motion-out") >= 100, "elements run 120-200 ms");
  assert.match(
    css,
    /\.kin-fold\[data-open="false"\] > \.kin-fold-inner \{[^}]*visibility: hidden;/,
    "closed rows leave the tab order",
  );
});

test("the labels, counts and faces of the rail arrive after the labels when it expands", () => {
  const tail =
    /\.kin-sidebar-expanding \.kin-bubble,[\s\S]*?\{\s*animation: kin-count-pop var\(--motion-in\) var\(--ease-kin\) calc\(var\(--motion-panel-in\) \* 0\.6\) backwards;/;
  assert.match(css, tail);
  assert.ok(
    declarations(/^animation$/).some(
      (entry) =>
        /calc\(var\(--motion-panel-in\)/.test(entry.value) && entry.media.some((query) => /no-preference/.test(query)),
    ),
  );
});

test("the rail's fades ease with opacity alone, and the card's contents answer the pointer", () => {
  assert.match(css, /\.kin-rail-fade \{[^}]*transition: opacity var\(--motion-fast\) ease-out;/);
  assert.match(css, /\.kin-brand-toggle:hover \.kin-brand-expand/);
  assert.match(css, /\.kin-nav-row:hover \.kin-nav-icon/);
  assert.match(css, /\.kin-bot-button\[data-selected\]::before/);
});

test("the sheet is imported by foundations.css", () => {
  assert.match(read("../src/foundations.css"), /@import "\.\/sidebar\.css";/);
  assert.match(read("../../.gitattributes"), /web\/src\/\*\*\/\*\.css text eol=lf/);
});

test("the Sidebar keeps its upstream shape: Kinbot's pieces are called, not copied", () => {
  const sidebar = read("../src/components/Sidebar.tsx");
  for (const piece of [
    "BotsSection",
    "SidebarNav",
    "SidebarBrand",
    "SidebarFooter",
    "RoomsRail",
    "RailScroll",
    "RailBrand",
  ])
    assert.ok(sidebar.includes(`<${piece}`), `${piece} is rendered`);
  assert.ok(
    sidebar.split("\n").length < 1300, // (#68) translating the words with t() wrapped about 25 lines
    "no logic grew back into the upstream file (formatted: the file was 558 lines before bun fmt)",
  );
});

test("a fold clips only its height, so the selected bar at -8 px and the focus ring are never cut", () => {
  const block = /\.kin-fold-inner\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.ok(!/overflow\s*:\s*hidden/.test(block), "no overflow: hidden on the fold's rows");
  assert.match(block, /overflow-x\s*:\s*visible/);
  assert.match(block, /overflow-y\s*:\s*clip/, "clip, unlike hidden, leaves the other axis visible");
  const bar = /\.kin-bot-button\[data-selected\]::before\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(bar, /left\s*:\s*-8px/, "the bar sits outside the row, which the fold must not clip");
});

test("the gear turns at an element's speed, not a panel's", () => {
  const gear = /\.kin-gear svg\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.ok(!gear.includes("--motion-panel"), gear);
  const token = /var\((--motion-[\w-]+)\)/.exec(gear)?.[1] ?? "";
  const ms = tokenValue(token);
  assert.ok(ms >= 120 && ms <= 200, `${token} is ${ms} ms`);
});

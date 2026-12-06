// fork: Kinbot's interaction feel and motion (fork-motion.css). happy-dom lays nothing out and runs no CSS, so the
// stylesheet is read as text: what the test pins is the contract the guides give (Guide · Interaction rules and
// Guide · Sidebar), not the pixels. The parent checks the feel in the running app.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../src/${path}`, import.meta.url)), "utf8");
const motion = read("fork-motion.css");
const fork = read("fork.css");

/** The declarations of the first rule whose selector (the text before its `{`) matches. */
function rule(css: string, selector: RegExp): string {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selector.test(match[1].replace(/\s+/g, " ").trim())) return match[2].replace(/\s+/g, " ").trim();
  }
  return assert.fail(`no rule for ${selector}`);
}

test("fork.css loads the motion sheet, which has to be a fork path", () => {
  assert.match(fork, /@import "\.\/fork-motion\.css";/);
  const quality = readFileSync(fileURLToPath(new URL("../../tools/fork-quality.mts", import.meta.url)), "utf8");
  assert.match(quality, /"web\/src\/fork-motion\.css"/);
  const attributes = readFileSync(fileURLToPath(new URL("../../.gitattributes", import.meta.url)), "utf8");
  assert.match(attributes, /web\/src\/fork-motion\.css text eol=lf/);
});

test("every interactive element eases between states, at zero specificity, and reduced motion zeroes it", () => {
  const base = rule(motion, /^:where\(\s*button,.*\[role="link"\]\s*\)$/);
  for (const property of ["background-color", "color", "border-color", "box-shadow", "opacity", "transform"]) {
    assert.match(base, new RegExp(`transition-property:[^;]*\\b${property}\\b`), property);
  }
  assert.match(base, /transition-duration: var\(--motion-fast\)/);
  assert.match(base, /transition-timing-function: ease-out/);
  const fast = /--motion-fast: (\d+)ms/.exec(motion);
  assert.ok(fast && Number(fast[1]) >= 120 && Number(fast[1]) <= 150, "the base duration is 120-150 ms");
  for (const element of ["button", "a[href]", "input", "select", "textarea", '[role="tab"]', '[role="switch"]']) {
    assert.ok(motion.includes(element), `${element} is in the base list`);
  }
  const reduced = /@media \(prefers-reduced-motion: reduce\) \{\s*:root \{([^}]*)\}/.exec(motion);
  assert.ok(reduced, "a reduce block sets the durations");
  for (const token of ["--motion-fast", "--motion-in", "--motion-out", "--motion-panel-in", "--motion-panel-out"]) {
    assert.match(reduced[1], new RegExp(`${token}: 0s`), token);
  }
});

test("pressed: primary 80 % of the fill (hover 90 %), tinted pieces darker, a subtle scale that never moves layout", () => {
  assert.match(rule(motion, /\):hover$/), /opacity: 0\.9/);
  const pressed = rule(motion, /\[data-pill="primary"\][^{]*\):active$/);
  assert.match(pressed, /opacity: 0\.8/);
  const tint = rule(motion, /hover:bg-hover.*:active/);
  assert.match(tint, /background-color: var\(--bg-press\)/);
  const press = rule(motion, /^:where\(button, \[role="button"\].*:active/);
  assert.match(press, /scale: 0\.98/);
  assert.doesNotMatch(press, /\b(width|height|margin|padding|top|left)\b/);
  assert.match(
    motion.replace(/\s+/g, " "),
    /:not\(:disabled, \[aria-disabled="true"\], \[aria-busy="true"\]/,
    "never on disabled or loading",
  );
});

test("focus ring: 2 px, the focus colour, keyboard only, outside the box, and it replaces the browser default", () => {
  const ring = rule(motion, /^:where\(:focus-visible\)/);
  assert.match(ring, /outline: 2px solid var\(--focus\)/);
  assert.match(ring, /outline-offset: 2px/);
  assert.doesNotMatch(
    motion.replace(/\/\*[\s\S]*?\*\//g, ""),
    /(^|[^-]):focus\b(?!-)/,
    "never a mouse-driven :focus ring",
  );
});

test("disabled is 45 % with not-allowed and no hover; loading keeps its look and shows the progress cursor", () => {
  const disabled = rule(motion, /:where\(:disabled, \[aria-disabled="true"\]\)/);
  assert.match(disabled, /opacity: 0\.45/);
  assert.match(disabled, /cursor: not-allowed/);
  const busy = rule(motion, /\[aria-busy="true"\]$/);
  assert.match(busy, /cursor: progress/);
  assert.doesNotMatch(busy, /opacity/);
});

test("selected never changes the font weight, so a row's width does not shift", () => {
  // A weight that depends on the selected state: `selected ? "font-semibold" : "font-medium"` or `on ? "… font-medium …"`.
  const weightInState = /(?:\?|&&)\s*"[^"]*\bfont-(?:medium|semibold|bold)\b/;
  for (const file of [
    "components/fork/RoomPanel.tsx",
    "components/fork/RoutineEditor.tsx",
    "components/fork/RoutineSetup.tsx",
    "components/fork/SettingsNav.tsx",
  ]) {
    assert.doesNotMatch(read(file), weightInState, file);
  }
  assert.match(
    read("components/fork/SettingsNav.tsx"),
    /text-left text-\[13\.5px\] font-medium"/,
    "the weight is on the base",
  );
});

test("sidebar: a 72 px rail that animates to 264 px in 240 ms and back in 180 ms on the guide's easing", () => {
  const sidebar = read("components/Sidebar.tsx");
  assert.match(sidebar, /RAIL_WIDTH/, "the collapsed rail takes its width from one constant");
  assert.doesNotMatch(sidebar, /w-\[88px\]/, "the old 88 px rail is gone");
  assert.match(read("lib/fork/sidebarMotion.ts"), /export const RAIL_WIDTH = 72;/);
  const ease = /--ease-kin: (cubic-bezier\([^)]*\));/.exec(fork);
  assert.equal(ease?.[1], "cubic-bezier(0.2, 0.8, 0.2, 1)");
  const tokens = (name: string) => Number(new RegExp(`--${name}: (\\d+)ms`).exec(motion)?.[1]);
  assert.equal(tokens("motion-panel-in"), 240);
  assert.equal(tokens("motion-panel-out"), 180);
  const expanding = rule(motion, /^\.kin-sidebar-expanding$/);
  assert.match(expanding, /kin-rail-expand var\(--motion-panel-in\) var\(--ease-kin\)/);
  assert.match(
    expanding,
    /kin-labels-in calc\(var\(--motion-panel-in\) \/ 2\) var\(--ease-kin\) calc\(var\(--motion-panel-in\) \/ 2\)/,
  );
  assert.match(
    rule(motion, /^\.kin-sidebar-collapsing$/),
    /kin-rail-collapse var\(--motion-panel-out\) var\(--ease-kin\)/,
  );
  assert.match(motion, /@keyframes kin-rail-expand \{\s*from \{\s*width: 72px;/);
  assert.match(motion, /@keyframes kin-rail-collapse \{\s*from \{\s*width: var\(--kin-sidebar-w, 264px\);/);
  assert.match(rule(motion, /^\.compact-sidebar > \*$/), /width: 72px/, "the faces' column is fixed");
});

test("the sidebar's keyframes only run when motion is allowed", () => {
  const stripped = motion.replace(/\/\*[\s\S]*?\*\//g, "");
  const at = stripped.indexOf(".kin-sidebar-expanding,");
  const open = stripped.lastIndexOf("@media (prefers-reduced-motion: no-preference)", at);
  assert.ok(open > 0, "the sidebar rules sit inside the no-preference block");
  assert.ok(!stripped.slice(open, at).includes("@media (prefers-reduced-motion: reduce)"), "...and in no other block");
  assert.doesNotMatch(fork, /kin-sidebar-reveal|kin-sidebar-enter/, "the old clip-path reveal is gone from fork.css");
});

test("overlays arrive in ~180 ms with a small scale and rise, leave in two thirds of that, and reduced motion drops both", () => {
  const tokens = (name: string) => Number(new RegExp(`--${name}: (\\d+)ms`).exec(motion)?.[1]);
  assert.ok(tokens("motion-in") >= 160 && tokens("motion-in") <= 200, "in: 160-200 ms");
  assert.ok(tokens("motion-out") <= (tokens("motion-in") * 2) / 3 + 1, "out: about two thirds of in");
  assert.match(
    motion,
    /@keyframes kin-pop-in \{\s*from \{\s*opacity: 0;\s*transform: scale\(0\.97\) translateY\(4px\);/,
  );
  // Every dialog, menu and popover already carries `pop-in`; the backdrop and the hover card get their own fade.
  assert.match(rule(motion, /^\.pop-in$/), /animation: kin-pop-in var\(--motion-in\) var\(--ease-kin\)/);
  assert.match(rule(motion, /^\.bot-modal-backdrop$/), /animation: kin-fade-in var\(--motion-in\)/);
  assert.match(rule(motion, /^\.kin-peek$/), /animation: kin-peek-in var\(--motion-in\)/);
  assert.match(rule(motion, /^\.kin-exit$/), /animation: kin-exit-pop var\(--motion-out\) ease-in forwards !important/);
  assert.match(rule(motion, /^\.kin-exit \*$/), /animation: none !important/, "a ghost never replays an entrance");
  assert.match(
    motion,
    /@keyframes kin-exit-down \{\s*to \{\s*transform: translateY\(100%\)/,
    "a phone sheet slides away",
  );
  for (const name of ["kin-pop-in", "kin-peek-in", "kin-exit-pop"]) {
    const body = new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`).exec(motion)?.[1] ?? "";
    assert.doesNotMatch(body, /\b(width|height|top|left|margin)\b/, `${name} only moves transform and opacity`);
  }
  const reduced =
    /@media \(prefers-reduced-motion: reduce\) \{\s*\.pop-in,\s*\.bot-modal-backdrop,\s*\.kin-peek \{\s*animation: none;/;
  assert.match(motion, reduced);
  assert.doesNotMatch(fork, /@keyframes kin-peek-in/, "the hover card's keyframe lives in one place");
});

test("the observer that makes overlay ghosts is installed once, in main, and the shared Modal asks it who is on top", () => {
  assert.match(read("main.tsx"), /installOverlayExit\(\); \/\/ fork/);
  assert.match(read("components/ui.tsx"), /modalPanels\(\)\.at\(-1\) === panel\.current/);
  assert.doesNotMatch(read("components/ui.tsx"), /querySelectorAll\("\[data-bot-modal\]"\)/);
  assert.match(read("components/ImageViewer.tsx"), /modalPanels\(\)\.at\(-1\) === panel\.current/);
});

test("new rows fade up, a count that changes pops, and neither runs under reduced motion", () => {
  // `fade-up` is Threebot's keyframe: it is reused, not copied.
  assert.equal([...motion.matchAll(/@keyframes fade-up/g)].length, 0);
  assert.match(rule(motion, /^\.fade-up$/), /animation: fade-up var\(--motion-in\) ease-out/);
  // Rows arrive from script (lib/fork/enter.ts): a CSS animation would replay each time React moves a row.
  for (const row of ["kin-chat-item", "kin-all-row", "kin-disc-card", "roster-row"]) {
    assert.doesNotMatch(motion, new RegExp(`\\.${row}\\b`), `${row} has no CSS entrance`);
  }
  assert.match(read("lib/fork/enter.ts"), /translate: "0 4px"/, "rows move by `translate`");
  for (const [file, row] of [
    ["components/fork/ChatItems.tsx", "kin-chat-item"],
    ["components/fork/AllChatRowItem.tsx", "kin-all-row"],
    ["components/fork/DiscussionCard.tsx", "kin-disc-card"],
    ["components/Sidebar.tsx", "roster-row"],
  ]) {
    const source = read(file);
    assert.ok(source.includes(row) && source.includes("ref={enterOnce}"), `${file}: ${row} arrives through enterOnce`);
  }
  assert.match(rule(motion, /^\.kin-count$/), /animation: kin-count-pop var\(--motion-in\) var\(--ease-kin\)/);
  assert.match(
    motion,
    /@keyframes kin-count-pop \{\s*0% \{\s*transform: scale\(0\.6\);\s*\}\s*60% \{\s*transform: scale\(1\.15\);/,
  );
  assert.match(
    motion,
    /@media \(prefers-reduced-motion: reduce\) \{\s*\.fade-up,\s*\.kin-count(?:,\s*\.[\w-]+)* \{\s*animation: none;/,
  );
  // The badges are keyed on their number, so a new number is a new element.
  // fork: every count of the sidebar's navigation (Needs you, All chats, Routines, Work) is one NavRow, keyed on its number.
  assert.match(read("components/fork/NavRow.tsx"), /key=\{badge\.value\}[\s\S]{0,60}"kin-count /);
  const index = readFileSync(fileURLToPath(new URL("../src/index.css", import.meta.url)), "utf8");
  assert.match(index, /@keyframes fade-up/, "the keyframe being reused is still Threebot's");
});

test("the rail's column never takes over the sidebar's height, so the list scrolls and the footer stays at the bottom", () => {
  // The list is `min-h-0 flex-1` and the footer is pinned below it; a `flex` here (unlayered) beats both utilities.
  for (const selector of [/^\.compact-sidebar > \*$/, /^\.kin-sidebar-expanding > \*$/]) {
    assert.doesNotMatch(rule(motion, selector), /\bflex\b/, String(selector));
  }
  assert.match(rule(motion, /^\.compact-sidebar > \*$/), /width: 72px/);
  assert.match(rule(motion, /^\.kin-sidebar-expanding > \*$/), /width: var\(--kin-sidebar-w\)/);
});

/** The text of the first `@layer <name> { … }` block, braces balanced. */
function layer(css: string, name: string): string {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const start = stripped.indexOf(`@layer ${name} {`);
  if (start < 0) return "";
  let depth = 0;
  for (let at = stripped.indexOf("{", start); at < stripped.length; at++) {
    if (stripped[at] === "{") depth++;
    if (stripped[at] === "}" && --depth === 0) return stripped.slice(start, at + 1);
  }
  return assert.fail(`@layer ${name} never closes`);
}

test("a utility on the element wins over the base: the defaults sit in Tailwind's components layer", () => {
  // Tailwind declares `theme, base, components, utilities`, so `components` comes before every utility. Two cases from
  // the app: ProfileManager's radios are `opacity-0` inside a disabled fieldset (they must stay invisible while it
  // saves), and the update button is `transition-[filter]` (its glow must not take the base's property list).
  const defaults = layer(motion, "components");
  assert.ok(defaults, "fork-motion.css has an @layer components block");
  assert.match(defaults, /transition-property: background-color/, "the base transition");
  assert.match(defaults, /opacity: 0\.45;\s*cursor: not-allowed/, "disabled");
  assert.match(defaults, /outline: 2px solid var\(--focus\)/, "the focus ring");
  assert.match(defaults, /cursor: progress/, "loading");
  const outside = motion.replace(/\/\*[\s\S]*?\*\//g, "").replace(defaults, "");
  assert.doesNotMatch(outside, /transition-property|opacity: 0\.45|cursor: progress/, "none of them is unlayered");
  // Presses stay unlayered: they have to beat the `hover:` utility that is also on while the pointer is down.
  assert.match(outside, /:active[^{]*\{\s*background-color: var\(--bg-press\)/);
  assert.match(outside, /scale: 0\.98/);
  assert.match(
    read("components/ProfileManager.tsx"),
    /type="radio" className="peer absolute inset-0 size-full cursor-pointer opacity-0"/,
  );
  assert.match(read("components/Sidebar.tsx"), /"update-button [^"]*transition-\[filter\]/);
});

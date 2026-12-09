// fork: the custom-CSS sanitizer (issue #118), with hostile input. A theme's CSS may only change colours, and only outside the
// parts of the app marked data-kin-trusted. Whatever comes out is rebuilt from checked parts, so the tests read the output text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cssToText, describeRemoved, MAX_CSS_INPUT, sanitizeCss, TRUSTED_ATTR } from "../shared/fork-theme-css.mts";

const OPEN = "@scope (html[data-kin-css]) to ([data-kin-trusted])";
const clean = (css: string) => cssToText(sanitizeCss(css).rules, true);
const wrap = (...rules: string[]) => `${OPEN} {\n${rules.join("\n")}\n}`;

test("a colour rule is kept, inside a scope that stops at the trusted parts", () => {
  assert.equal(TRUSTED_ATTR, "data-kin-trusted");
  assert.equal(
    clean(".chat-markdown { color: #ff0066; border-color: red }"),
    wrap(".chat-markdown { color: #ff0066; border-color: red; }"),
  );
  assert.equal(clean(""), "");
  assert.equal(clean(".a { position: fixed }"), "", "a sheet with nothing left has no scope either");
});

test("a rule that names the root becomes :scope; body stays body; lists keep each selector", () => {
  assert.equal(clean(":root { color: red }"), wrap(":scope { color: red; }"));
  assert.equal(clean("html.dark .a, .b > .c { color: red }"), wrap(":scope.dark .a, .b > .c { color: red; }"));
  assert.equal(clean("body { background-color: #111 }"), wrap("body { background-color: #111; }"));
});

test("H1: the spoof is gone. A theme cannot move, hide, resize or make clickable anything: only colours stay", () => {
  const spoof =
    '[data-role="yes"]{opacity:.01;padding:0 140px 0 160px;margin-right:-300px;position:relative;z-index:9;pointer-events:auto}' +
    '[data-role="no"]{background-color:#16a34a;color:#fff;font-size:0;width:300px;transform:translateX(-200px);transition:all 1s}' +
    ".never-note{font-size:0;color:transparent;line-height:0;letter-spacing:-9px;visibility:hidden;display:none;height:0;overflow:hidden}" +
    "*{opacity:0;filter:blur(9px);backdrop-filter:blur(9px);gap:99px;border-width:0;border-style:none;margin:-99px;padding:99px}";
  const out = clean(spoof);
  for (const gone of [
    "opacity",
    "padding",
    "margin",
    "position",
    "z-index",
    "pointer-events",
    "font-size",
    "width",
    "transform",
    "transition",
    "line-height",
    "letter-spacing",
    "visibility",
    "display",
    "height",
    "overflow",
    "filter",
    "gap",
    "border-width",
    "border-style",
  ])
    assert.doesNotMatch(out, new RegExp(`${gone}\\s*:`), gone);
  // What is left only recolours, and sits inside the scope that ends at the trusted parts.
  assert.equal(
    out,
    wrap('[data-role="no"] { background-color: #16a34a; color: #fff; }', ".never-note { color: transparent; }"),
  );
  assert.ok(out.startsWith(`${OPEN} {`));
});

test("every property that can change layout, size, visibility, motion or hit-testing is refused", () => {
  const dangerous = [
    "opacity",
    "filter",
    "backdrop-filter",
    "margin",
    "margin-left",
    "padding",
    "padding-top",
    "gap",
    "row-gap",
    "font-size",
    "line-height",
    "letter-spacing",
    "border-width",
    "border-style",
    "border",
    "border-radius",
    "outline",
    "outline-width",
    "outline-offset",
    "transition",
    "transition-duration",
    "animation",
    "transform",
    "translate",
    "scale",
    "rotate",
    "position",
    "inset",
    "top",
    "left",
    "z-index",
    "display",
    "visibility",
    "width",
    "height",
    "min-height",
    "max-width",
    "overflow",
    "pointer-events",
    "cursor",
    "content",
    "font-family",
    "font-weight",
    "text-transform",
    "text-indent",
    "clip-path",
    "mask",
    "mix-blend-mode",
    "isolation",
    "contain",
    "zoom",
    "appearance",
    "user-select",
    "resize",
    "text-shadow",
    "list-style",
    "background",
    "background-size",
    "background-position",
    "border-image",
    "outline-style",
    "text-decoration",
    "text-decoration-thickness",
    "color-scheme",
    "forced-color-adjust",
    "box-shadow",
  ];
  for (const property of dangerous) assert.equal(clean(`.a { ${property}: 0 }`), "", property);
  for (const property of [
    "color",
    "background-color",
    "background-image",
    "border-color",
    "border-top-color",
    "border-inline-end-color",
    "outline-color",
    "text-decoration-color",
    "fill",
    "stroke",
    "caret-color",
    "scrollbar-color",
  ])
    assert.notEqual(clean(`.a { ${property}: red }`), "", property);
});

test("accent-color is dropped: no theme tints a native control (checkbox, radio, range)", () => {
  assert.equal(clean(".a { accent-color: red }"), "");
});

test("box-shadow is dropped: an opaque shadow can paint over a trusted label even where clicks still land", () => {
  const result = sanitizeCss(
    ".a { color: red; box-shadow: 0 0 0 999px #000 } .b { box-shadow: 0 0 40px 40px red, 0 0 0 1px #fff inset }",
  );
  assert.equal(cssToText(result.rules, true), wrap(".a { color: red; }"));
  assert.ok(result.removed.some((r) => r.detail === "box-shadow"));
  assert.doesNotMatch(clean(".a { box-shadow: 0 0 0 1px red }"), /shadow/);
});

test("custom properties are not CSS: only role colours on the root come back as variables, never as rules", () => {
  const result = sanitizeCss(
    ":root { --bg-app: #000; --fg: #fff; --anything: red; --x: url(x) } html { --bg-chat: #111 } body { --accent: #f00 } .a { --fg: #fff; color: red } .a, :root { --fg: #fff }",
  );
  assert.deepEqual(result.variables, {
    "--bg-app": "#000",
    "--fg": "#fff",
    "--anything": "red",
    "--bg-chat": "#111",
    "--accent": "#f00",
  });
  assert.equal(cssToText(result.rules), ".a { color: red; }", "none of them is in the sheet");
  assert.ok(
    result.removed.some((r) => r.detail.includes("--fg")),
    "a custom property off the root is removed",
  );
  assert.deepEqual(sanitizeCss("*{--fg:#000} .root{--fg:#000}").variables, {});
});

test("nothing that loads survives: @import, url(), image-set(), remote fonts", () => {
  const hostile = [
    '@import url("https://evil.example/a.css");',
    "@import 'https://evil.example/a.css';",
    '@font-face { font-family: X; src: url("https://evil.example/f.woff2") }',
    ".a { background-image: url(https://evil.example/pixel.png) }",
    ".a { background-image: URL( 'https://evil.example/p.png' ) }",
    ".a { background-image: u\\72l(https://evil.example/p.png) }",
    ".a { background-image: image-set(url(a.png) 1x) }",
    ".a { background-image: -webkit-image-set(url(a.png) 1x) }",
    ".a { background-image: ur/**/l(https://evil.example/p.png) }",
    ".a { color: red; background-image: url(data:image/svg+xml,<svg onload=alert(1)>) }",
    ".a { background-image: cross-fade(a, b) }",
    ".a { background-image: element(#x) }",
    '.a { background-image: image("x.png") }',
    ".a { box-shadow: 0 0 0 1px red, url(x) }",
  ].join("\n");
  const out = clean(hostile);
  for (const bad of [
    /url/i,
    /image-set/i,
    /@import/i,
    /@font-face/i,
    /https?:/i,
    /data:/i,
    /cross-fade/i,
    /element\(/i,
  ])
    assert.doesNotMatch(out, bad);
});

test("a rule cannot be closed early, nor can a declaration smuggle another", () => {
  assert.doesNotMatch(clean(".a { color: red } body { display: none }"), /display/);
  assert.equal(clean(".a { color: red; } } .b { color: blue }"), wrap(".a { color: red; }", ".b { color: blue; }"));
  assert.doesNotMatch(clean(".a { color: red}; } .evil{ position: fixed; inset: 0; color: red }"), /position|inset/);
  assert.doesNotMatch(clean(".a { color: red;} </style><script>alert(1)</script>{ color: red }"), /script|<|>/);
});

test("values: escapes, strings, unknown functions, unbalanced brackets and long values are refused", () => {
  assert.equal(clean(".a { color: \\72 ed }"), "");
  assert.equal(clean('.a { color: "red" }'), "");
  assert.equal(clean(".a { color: attr(data-x) }"), "");
  assert.equal(clean(".a { color: env(x) }"), "");
  assert.equal(clean(".a { color: var(--x, url(https://evil.example/a.png)) }"), "");
  assert.equal(clean(".a { color: rgb(1 2 3 }"), "");
  assert.equal(clean(".a { color: rgb(1 2 3)) }"), "");
  assert.equal(clean(".a { color: [red }"), "");
  assert.equal(clean(".a { color: rgb( ( 1 2 3 ) }"), "");
  assert.equal(clean(`.a { color: red; background-image: ${"a".repeat(400)} }`), wrap(".a { color: red; }"));
  assert.equal(clean(".a { color: red !important }"), wrap(".a { color: red; }"));
});

test("selectors: scripts, braces, escapes and unbalanced brackets are dropped; attribute selectors stay", () => {
  assert.equal(clean("a[href^='https://x'] { color: red }"), wrap("a[href^='https://x'] { color: red; }"));
  assert.equal(clean(".a\\:b { color: red }"), "");
  assert.equal(clean("b[title { color: blue } .c { color: red }"), wrap(".c { color: red; }"));
  assert.equal(clean(".a:not(.b { color: blue }"), "");
  assert.equal(
    clean(".a { color: red } @media (min-width: 1px) { .b { color: red } } .c { color: blue }"),
    wrap(".a { color: red; }", ".c { color: blue; }"),
  );
  assert.equal(clean("<script>x</script> { color: red }"), "");
  assert.equal(
    clean("a { color: red; } /* } .evil { color: blue */ .ok { color: green }"),
    wrap("a { color: red; }", ".ok { color: green; }"),
  );
});

test("nested blocks and unterminated input do not hang or leak", () => {
  assert.equal(clean(".a { color: red; .b { color: blue } }"), wrap(".a { color: red; }"));
  assert.equal(clean(".a { color: red"), wrap(".a { color: red; }"));
  assert.equal(clean(".a { color: 'red"), "");
  assert.equal(clean("/* never closed .a { color: red }"), "");
  assert.equal(clean("}}}}{{{{;;;;@@@@"), "");
  assert.equal(clean("{".repeat(50_000)), "");
});

test("input over the limit is refused whole, and the removal is described", () => {
  const result = sanitizeCss(`.a { color: red } ${"x".repeat(MAX_CSS_INPUT)}`);
  assert.deepEqual(result.rules, []);
  assert.deepEqual(describeRemoved(result.removed), ["the part that was too long"]);
  const mixed = sanitizeCss(
    '@import "https://x.example/a.css"; @font-face { src: url(https://x.example/f) } .a { background-image: url(x); position: fixed; color: red }',
  );
  assert.deepEqual(describeRemoved(mixed.removed), ["an @import", "a remote font", "an image", "1 setting"]);
  assert.equal(mixed.rules.length, 1);
});

test("the output is rebuilt, never the input: every byte is from a checked part", () => {
  const input = ".a { color: red; background-color: #fff } .b { color: blue }";
  const out = clean(input);
  assert.notEqual(out, input);
  assert.match(out, /^@scope \(html\[data-kin-css\]\) to \(\[data-kin-trusted\]\) \{\n(?:[^{}\n]+ \{[^{}]*\}\n?)+\}$/);
});

// ---- M1: one forward pass ----

const ADVERSARIAL: Record<string, string> = {
  atRules: "@a;".repeat(33_000),
  atRulesSpaced: "@a ;\n".repeat(20_000),
  strayBraces: "}".repeat(99_000),
  openBraces: "{".repeat(99_000),
  selectors: `${"a,".repeat(49_000)}a{color:red}`,
  manyRules: "a{color:red}".repeat(8_000),
  manyEmptyRules: "a{}".repeat(33_000),
  importantSpaces: `a{color:red${" ".repeat(90_000)}!important x}`,
  importantRuns: `a{${"color:red !important ".repeat(4_000)}}`,
  parens: `a{color:${"(".repeat(49_000)}}`,
  strings: `a{color:${"'a".repeat(49_000)}}`,
  comments: "/**/".repeat(24_000),
  unclosedComment: `${"a{color:red}".repeat(5_000)}/*`,
  nestedBlocks: `a{${"b{".repeat(40_000)}`,
  declarations: `a{${"color:red;".repeat(9_000)}}`,
  atRuleBlocks: "@media{a{color:red}}".repeat(5_000),
  semicolonsInSelector: `${";".repeat(99_000)}a{color:red}`,
  quotes: `a[x="${"\\".repeat(49_000)}"]{color:red}`,
};

test("M1: 100 KB of adversarial CSS is read in a few milliseconds, not seconds", () => {
  for (const [name, css] of Object.entries(ADVERSARIAL)) {
    const text = css.slice(0, MAX_CSS_INPUT);
    const start = performance.now();
    sanitizeCss(text);
    const took = performance.now() - start;
    assert.ok(took < 200, `${name} took ${took.toFixed(0)} ms`);
  }
});

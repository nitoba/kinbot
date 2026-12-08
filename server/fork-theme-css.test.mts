// fork: the custom-CSS sanitizer (issue #118), with hostile input. Whatever comes out is rebuilt from checked parts, so the
// tests read the output text: it must hold nothing that loads, nothing that escapes a rule, nothing outside the allow-list.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CSS_SCOPE, cssToText, describeRemoved, MAX_CSS_INPUT, sanitizeCss } from "../shared/fork-theme-css.mts";

const clean = (css: string) => cssToText(sanitizeCss(css).rules, CSS_SCOPE);

test("a plain rule is kept and scoped to the app root", () => {
  assert.equal(
    clean(".chat-markdown { color: #ff0066; border-radius: 6px }"),
    `${CSS_SCOPE} .chat-markdown { color: #ff0066; border-radius: 6px; }`,
  );
});

test("a rule that names the root becomes the root; lists keep each selector scoped", () => {
  assert.equal(clean("body { opacity: .9 }"), `${CSS_SCOPE} { opacity: .9; }`);
  assert.equal(clean(":root { --accent: #f06 }"), `${CSS_SCOPE} { --accent: #f06; }`);
  assert.equal(
    clean("html.dark .a, .b > .c { color: red }"),
    `${CSS_SCOPE}.dark .a, ${CSS_SCOPE} .b > .c { color: red; }`,
  );
});

test("nothing that loads survives: @import, url(), image-set(), remote fonts", () => {
  const hostile = [
    '@import url("https://evil.example/a.css");',
    "@import 'https://evil.example/a.css';",
    '@font-face { font-family: X; src: url("https://evil.example/f.woff2") }',
    ".a { background: url(https://evil.example/pixel.png) }",
    ".a { background-image: URL( 'https://evil.example/p.png' ) }",
    ".a { background: u\\72l(https://evil.example/p.png) }",
    ".a { background: image-set(url(a.png) 1x) }",
    ".a { background: -webkit-image-set(url(a.png) 1x) }",
    ".a { background: ur/**/l(https://evil.example/p.png) }",
    ".a { color: red; background: url(data:image/svg+xml,<svg onload=alert(1)>) }",
    ".a { list-style: url(x) }",
    ".a { cursor: url(x), auto }",
    ".a { border-image: url(x) 30 }",
    ".a { content: url(x) }",
    ".a { mask: url(x) }",
    ".a { behavior: url(x.htc) }",
    ".a { -moz-binding: url(x) }",
    ".a { width: expression(alert(1)) }",
    '.a { background: image("x.png") }',
  ].join("\n");
  const out = clean(hostile);
  for (const bad of [
    /url/i,
    /image-set/i,
    /@import/i,
    /@font-face/i,
    /https?:/i,
    /data:/i,
    /expression/i,
    /binding/i,
    /behavior/i,
  ])
    assert.doesNotMatch(out, bad);
  assert.doesNotMatch(out, /\.a \{ (?:content|mask|cursor|list-style|border-image)/);
});

test("a rule cannot be closed early, nor can a declaration smuggle another", () => {
  assert.doesNotMatch(clean(".a { color: red } body { display: none }"), /display/);
  assert.equal(
    clean(".a { color: red; } } .b { color: blue }"),
    `${CSS_SCOPE} .a { color: red; }\n${CSS_SCOPE} .b { color: blue; }`,
  );
  const out = clean(".a { color: red}; } .evil{ position: fixed; inset: 0; background: red }");
  assert.doesNotMatch(out, /position|inset/);
  assert.doesNotMatch(clean(".a { background: red;} </style><script>alert(1)</script>{ color: red }"), /script|<|>/);
  assert.doesNotMatch(clean(".a { color: red; background: blue } } { color: red"), /evil/);
});

test("layout, overlay and script-adjacent properties are not on the allow-list", () => {
  const out = clean(
    ".a { position: fixed; top: 0; left: 0; z-index: 99999; width: 100vw; height: 100vh; display: none; visibility: hidden; pointer-events: none; transform: scale(9); font-family: Evil; content: 'x'; animation: spin 1s; overflow: hidden; color: red }",
  );
  assert.equal(out, `${CSS_SCOPE} .a { color: red; }`);
});

test("values: escapes, strings, unknown functions, var() with a url, and long values are refused", () => {
  assert.equal(clean(".a { color: \\72 ed }"), "");
  assert.equal(clean('.a { color: "red" }'), "");
  assert.equal(clean(".a { color: attr(data-x) }"), "");
  assert.equal(clean(".a { color: env(x) }"), "");
  assert.equal(clean(".a { color: var(--x, url(https://evil.example/a.png)) }"), "");
  assert.equal(
    clean(`.a { color: red${" ".repeat(10)}; background: ${"a".repeat(400)} }`),
    `${CSS_SCOPE} .a { color: red; }`,
  );
  assert.equal(clean(".a { color: red !important }"), `${CSS_SCOPE} .a { color: red; }`);
});

test("gradients and colour functions are fine", () => {
  assert.equal(
    clean(
      ".a { background: linear-gradient(90deg, oklch(0.5 0.1 200), rgb(1 2 3 / 50%)); box-shadow: 0 1px 2px rgba(0,0,0,.2) }",
    ),
    `${CSS_SCOPE} .a { background: linear-gradient(90deg, oklch(0.5 0.1 200), rgb(1 2 3 / 50%)); box-shadow: 0 1px 2px rgba(0,0,0,.2); }`,
  );
  assert.equal(clean(".a { color: calc(1px + var(--x)) }"), `${CSS_SCOPE} .a { color: calc(1px + var(--x)); }`);
  assert.equal(clean(".a { padding: calc(4px + 2px) }"), `${CSS_SCOPE} .a { padding: calc(4px + 2px); }`);
});

test("selectors: scripts, braces and escapes are dropped; attribute selectors stay", () => {
  assert.equal(clean("a[href^='https://x'] { color: red }"), `${CSS_SCOPE} a[href^='https://x'] { color: red; }`);
  assert.equal(clean(".a\\:b { color: red }"), "");
  assert.equal(
    clean(".a { color: red } @media (min-width: 1px) { .b { color: red } } .c { color: blue }"),
    `${CSS_SCOPE} .a { color: red; }\n${CSS_SCOPE} .c { color: blue; }`,
  );
  assert.equal(clean("<script>x</script> { color: red }"), "");
  assert.equal(
    clean("a { color: red; } /* } .evil { color: blue */ .ok { color: green }"),
    `${CSS_SCOPE} a { color: red; }\n${CSS_SCOPE} .ok { color: green; }`,
  );
});

test("nested blocks and unterminated input do not hang or leak", () => {
  assert.equal(clean(".a { color: red; .b { color: blue } }"), `${CSS_SCOPE} .a { color: red; }`);
  assert.equal(clean(".a { color: red"), `${CSS_SCOPE} .a { color: red; }`);
  assert.equal(clean(".a { color: 'red"), "");
  assert.equal(clean("/* never closed .a { color: red }"), "");
  assert.equal(clean("}}}}{{{{;;;;@@@@"), "");
  const deep = `${"{".repeat(50_000)}`;
  assert.equal(clean(deep), "");
});

test("input over the limit is refused whole, and the removal is described", () => {
  const result = sanitizeCss(`.a { color: red } ${"x".repeat(MAX_CSS_INPUT)}`);
  assert.deepEqual(result.rules, []);
  assert.deepEqual(describeRemoved(result.removed), ["the part that was too long"]);
  const mixed = sanitizeCss(
    '@import "https://x.example/a.css"; @font-face { src: url(https://x.example/f) } .a { background: url(x); position: fixed; color: red }',
  );
  assert.deepEqual(describeRemoved(mixed.removed), ["an @import", "a remote font", "an image", "1 setting"]);
  assert.equal(mixed.rules.length, 1);
});

test("the output is rebuilt, never the input: every byte is from a checked part", () => {
  const input = ".a { color: red; background: #fff } .b { color: blue }";
  const out = cssToText(sanitizeCss(input).rules, CSS_SCOPE);
  assert.notEqual(out, input);
  assert.match(out, /^(?:html\[data-kin-css\][^{}]*\{[^{}]*\}\n?)+$/);
});

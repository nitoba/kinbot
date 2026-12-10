// (#120) The skills store's stylesheet holds the rules the design set: nothing moves without the no-preference query, every
// duration is a motion token, colours are tokens, no spinner, no native select, and every state of the sheet has its style.
// happy-dom runs no CSS, so the file is read as text; the parent checks the feel in the running app.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const css = readFileSync(`${src}skills.css`, "utf8");
const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Every declaration with the media queries around it. */
function declarations() {
  const out: { selector: string; property: string; value: string; media: string[] }[] = [];
  const walk = (text: string, media: string[]) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      if (open < 0) break;
      const head = text.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      for (; j < text.length && depth; j++) depth += text[j] === "{" ? 1 : text[j] === "}" ? -1 : 0;
      const body = text.slice(open + 1, j - 1);
      if (head.startsWith("@media")) walk(body, [...media, head]);
      else if (head.startsWith("@keyframes")) void 0;
      else
        for (const part of body.split(";")) {
          const at = part.indexOf(":");
          if (at > 0)
            out.push({ selector: head, property: part.slice(0, at).trim(), value: part.slice(at + 1).trim(), media });
        }
      i = j;
    }
  };
  walk(bare, []);
  return out;
}
const all = declarations();
const rulesOf = (selector: string) => all.filter((d) => d.selector === selector);
const has = (selector: string, property: string, value: RegExp) =>
  assert.ok(
    rulesOf(selector).some((d) => d.property === property && value.test(d.value)),
    `${selector} { ${property}: ${value} }`,
  );

test("every animation is behind (prefers-reduced-motion: no-preference), and keyframes only run from there", () => {
  const animated = all.filter((d) => d.property === "animation" || d.property === "animation-name");
  assert.ok(animated.length >= 12, "the storyboard's eight steps animate");
  for (const d of animated)
    assert.ok(
      d.media.some((m) => /prefers-reduced-motion:\s*no-preference/.test(m)),
      `${d.selector} animates outside the query`,
    );
});

test("durations are motion tokens or multiples of them, so reduced motion (every token 0 s) stops them too", () => {
  for (const d of all.filter((x) => /^(transition|animation)(-duration)?$/.test(x.property))) {
    const literal =
      d.value
        .replace(/var\([^)]*\)/g, "")
        .replace(/calc\([^)]*\)/g, "")
        .match(/\b\d+(\.\d+)?m?s\b/g) ?? [];
    for (const time of literal)
      assert.ok(
        ["0s", "1.2s", "1.6s"].includes(time) || /animation-delay/.test(d.value),
        `${d.selector}: literal ${time} in "${d.value}"`,
      );
  }
  // 1.2 s and 1.6 s are the looping pulse of work in progress and the book; both are animations, behind the query.
  for (const d of all.filter((x) => /1\.[26]s/.test(x.value)))
    assert.ok(
      d.media.some((m) => /no-preference/.test(m)),
      d.selector,
    );
});

test("colours are tokens: no hex, rgb or hsl anywhere in the sheet", () => {
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(bare, /\b(?:rgb|rgba|hsl|hsla)\(/);
});

test("no spinner in the store's code or style", () => {
  const files = readdirSync(`${src}components/kinbot`).filter((f) => f.startsWith("Skill"));
  assert.ok(files.length >= 10);
  // Comments may say "no spinner"; only code counts.
  const code = (f: string) =>
    readFileSync(`${src}components/kinbot/${f}`, "utf8").replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "");
  for (const f of files) assert.doesNotMatch(code(f), /<Spinner|animate-spin|Loader2|spinner/i, f);
  assert.doesNotMatch(bare, /spinner|animate-spin|rotate\(360deg\)/i);
});

test("no native select and every <details> in the store has the app's chevron", () => {
  for (const f of readdirSync(`${src}components/kinbot`).filter((name) => name.startsWith("Skill"))) {
    const code = readFileSync(`${src}components/kinbot/${f}`, "utf8");
    assert.doesNotMatch(code, /<select[\s>]|<datalist/, f);
    for (const m of code.matchAll(/<details[^>]*>/g)) assert.match(m[0], /kin-disclosure/, `${f}: ${m[0]}`);
  }
});

test("the styled pieces of the design exist: segmented control, chips, status strips and the dividers use the role tokens", () => {
  // The segmented control's look is shared with Connectors (connectors.css): a track that can be seen, the pill set in it.
  const shared = readFileSync(`${src}connectors.css`, "utf8");
  const track = /:is\([^)]*\.kin-skills\) \.kin-seg \{([^}]*)\}/.exec(shared)?.[1] ?? "";
  assert.match(track, /background:[^;]*var\(--fg\)/);
  assert.match(track, /padding: 4px/);
  assert.match(shared, /:is\([^)]*\.kin-skills\) \.kin-seg-pill \{[^}]*background: var\(--bg-elevated\)/);
  has('.kin-skill-chip[aria-pressed="true"]', "background", /var\(--fill-2\)/);
  has('.kin-skill-chip[aria-pressed="true"]', "border-color", /var\(--border-strong\)/);
  has(".kin-skill-add", "background", /var\(--fill-2\)/);
  has('.kin-skill-sheet-actions [data-pill="soft"]', "background", /var\(--fill-2\)/);
  has(".kin-skill-banner.is-warn,\n.kin-skill-note.is-warn", "background", /var\(--warn-bg\)/);
  has(".kin-skill-note.is-danger", "background", /var\(--danger-bg\)/);
  has(".kin-skill-official", "background", /var\(--success-bg\)/);
  has(".kin-skill-header", "border-bottom", /var\(--border\)/);
});

test("the phone is a whole page with one column and the add button pinned", () => {
  const phone = all.filter((d) => d.media.some((m) => /max-width: 760px/.test(m)));
  const on = (selector: string, property: string, value: RegExp) =>
    assert.ok(
      phone.some((d) => d.selector === selector && d.property === property && value.test(d.value)),
      selector,
    );
  on(".kin-skill-grid", "grid-template-columns", /minmax\(0, 1fr\)\)?$/);
  on(".kin-skill-detail-add", "position", /fixed/);
  on(".skills-page.kin-skills", "height", /100dvh/);
  const shape = readFileSync(`${src}lib/kinbot/modalShape.ts`, "utf8");
  assert.match(shape, /"skills-page"/);
});

test("foundations.css loads the sheet, and the sheet has LF endings", () => {
  assert.match(readFileSync(`${src}foundations.css`, "utf8"), /@import "\.\/skills\.css";/);
  assert.match(
    readFileSync(fileURLToPath(new URL("../../.gitattributes", import.meta.url)), "utf8"),
    /web\/src\/\*\*\/\*\.css text eol=lf/,
  );
});

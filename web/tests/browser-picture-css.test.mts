// The Browser view's picture fills its stage. Every stylesheet is global, and a rule elsewhere that named the picture's own
// classes once gave it the 172 px box of the Settings › Access drawing: the live page showed in a narrow strip at the left
// and the stream was asked for a phone-sized page. happy-dom runs no CSS, so the stylesheets are read as text.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const sheets = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".css"))
  .map((name) => ({ name, css: readFileSync(src + name, "utf8").replace(/\/\*[\s\S]*?\*\//g, "") }));

/** Each rule's selector list and body (the innermost braces, so a rule inside @media counts too). */
function rules(css: string) {
  return [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selectors: selector!.split(",").map((part) => part.trim()),
    body: body!,
  }));
}

/** The part of a selector that names the element it styles: what follows its last combinator. */
const subject = (selector: string) => selector.split(/\s*[\s>+~]\s*/).at(-1) ?? "";

const pictureClass = /\.kin-screen(-picture)?(?![\w-])/;
const sizing =
  /(^|;)\s*(width|height|min-width|max-width|min-height|max-height|flex(-basis)?|border(-width)?|position|display)\s*:/;

test("only the Browser view's stylesheet sizes the live picture and its frame", () => {
  assert.ok(sheets.some((sheet) => sheet.name === "browser.css"));
  const found: string[] = [];
  for (const sheet of sheets) {
    if (sheet.name === "browser.css") continue;
    for (const rule of rules(sheet.css))
      for (const selector of rule.selectors)
        if (pictureClass.test(subject(selector)) && sizing.test(rule.body)) found.push(`${sheet.name}: ${selector}`);
  }
  assert.deepEqual(found, []);
});

test("the Settings › Access drawing keeps its own small screen under its own name", () => {
  const settings = sheets.find((sheet) => sheet.name === "settings.css")!.css.replace(/\s+/g, " ");
  assert.match(settings, /\.kin-access-screen \{[^}]*width: 172px;[^}]*height: 108px/);
  const access = readFileSync(
    fileURLToPath(new URL("../src/components/kinbot/SettingsAccess.tsx", import.meta.url)),
    "utf8",
  );
  assert.match(access, /className="kin-access-screen"/);
  assert.doesNotMatch(access, /className="kin-screen/);
});

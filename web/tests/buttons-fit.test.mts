// Buttons keep to one line and inside their place, and the ink on a filled one can be read: the rules of the shared pieces.
// How they look at each width is scripts/ui-audit.mts's job, in a real browser.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, afterEach, test } from "node:test";
import { contrast, NAMED_COLORS, luminance } from "../../shared/avatar-color.mts";
import { moduleEnv, src } from "./harness.mts";

const env = await moduleEnv("buttons-fit", (path) =>
  [
    `export { Pill, IconButton, RoundButton } from ${path("components/ui.tsx")};`,
    `export { ModalFooter } from ${path("components/kinbot/ModalFooter.tsx")};`,
    `export { BotPeek, peekTop } from ${path("components/kinbot/BotPeek.tsx")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h, mod } = env;
Object.defineProperty(globalThis, "DOMRect", { configurable: true, value: env.window.DOMRect });
const { Pill, IconButton, RoundButton, ModalFooter, BotPeek, peekTop, useApp } = mod as any;
afterEach(() => env.unmount());
after(() => env.close());
const css = (file: string) => readFileSync(`${src}${file}`, "utf8");

test("a pill is one line and no wider than its place; a round button is never squeezed", async () => {
  await env.mount(h("div", null, h(Pill, null, "Abrir"), h(IconButton), h(RoundButton)));
  const [pill, ...round] = document.querySelectorAll("button");
  assert.ok(pill.classList.contains("kf-btn"));
  assert.match(css("finish.css"), /\.kf-btn \{[^}]*max-width: 100%;[^}]*white-space: nowrap;/);
  for (const button of round) assert.ok(button.classList.contains("shrink-0"));
});

test("any centred button is one line and its icon keeps its size", () => {
  const index = css("index.css");
  assert.match(index, /\.items-center:not\(\.flex-col, \.text-left\)[^{]*\{[^}]*white-space: nowrap;/);
  assert.match(index, /> :where\(svg\) \{\s*flex-shrink: 0;/);
});

test("a dialog's buttons go below each other when they don't fit", async () => {
  await env.mount(h(ModalFooter, { note: "A note" }, h(Pill, null, "Excluir")));
  assert.ok(document.querySelector(".kin-modal-foot"));
  assert.match(css("foundations.css"), /\.kin-modal-foot \{[^}]*flex-wrap: wrap;/);
});

test("the hover card's button says a short word and tells a screen reader the whole", async () => {
  const name = "Assistente Financeiro da Empresa Biosistêmica";
  const bot = { slug: "a", name, shape: "sphere", color: "blue", projectId: "p", mainThreadId: "t", createdAt: "" };
  useApp.setState({ bots: { a: bot }, threads: {}, tasks: [], providers: [] });
  globalThis.fetch = async () => Response.json([]);
  await env.mount(h(BotPeek, { bot }, h("button", null, "face")));
  await env.act(async () => {
    document.querySelector("main span")!.dispatchEvent(new window.PointerEvent("pointerover", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
  assert.ok(document.querySelector(".kin-peek"), document.body.innerHTML);
  const open = document.querySelector(`.kin-peek [aria-label$="${name}"][data-pill="primary"]`);
  assert.equal(open?.textContent?.trim(), "Open");
});

test("the hover card stays whole inside the window, with air", () => {
  assert.equal(peekTop({ top: 300, height: 40 }, 200, 800), 280);
  assert.equal(peekTop({ top: 760, height: 40 }, 226, 800), 562);
  assert.equal(peekTop({ top: 0, height: 40 }, 200, 800), 12);
});

test("the ink on a bot's colour is at least 4.5:1, whatever the colour", () => {
  const rule = /--on-bot: color\(\s*from var\(--bot\) xyz-d65[^;]*\(([\d.]+) - y\)/.exec(css("foundations.css"));
  assert.ok(rule, "the ink follows the fill's luminance");
  const limit = Number(rule[1]);
  const ink = (fill: string) => (luminance(fill) < limit ? "#ffffff" : "#000000");
  const greys = Array.from({ length: 256 }, (_, n) => `#${n.toString(16).padStart(2, "0").repeat(3)}`);
  for (const fill of [...Object.values(NAMED_COLORS), ...greys])
    assert.ok(contrast(ink(fill), fill) >= 4.5, `${fill} with ${ink(fill)}: ${contrast(ink(fill), fill).toFixed(2)}`);
});

test("no row scrolls sideways by hand: ScrollStrip is the way", () => {
  // Code, a command, a table: read along a line, not picked from.
  const allowed = new Set(["RouterForm.tsx", "SettingsDialog.tsx"]);
  for (const dir of ["components", "components/kinbot"])
    for (const file of readdirSync(`${src}${dir}`))
      if (file.endsWith(".tsx") && !allowed.has(file))
        assert.doesNotMatch(css(`${dir}/${file}`), /overflow-x-(auto|scroll)/, file);
});

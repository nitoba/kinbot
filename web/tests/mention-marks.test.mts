// The names a message calls are marked over the text box: the same words in the same places, only the names standing out.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv(
  "mention-marks",
  (path) => `export { MentionMarks } from ${path("components/kinbot/composer/MentionMarks.tsx")};`,
);
const { h, mod } = env;
const { MentionMarks } = mod as any;
after(() => env.close());
afterEach(() => env.unmount());

const WHO = [{ name: "Ana", color: "red" }, { name: "Ana Clara", color: "blue" }, { name: "everyone" }];
const show = async (text: string, who: readonly object[] = WHO) => {
  await env.unmount();
  await env.mount(h("div", {}, h("textarea", { defaultValue: text }), h(MentionMarks, { text, who })));
  return document.querySelector<HTMLElement>(".kin-marks");
};
const marks = (box: HTMLElement | null) => [...(box?.querySelectorAll("mark") ?? [])].map((mark) => mark.textContent);

test("only names that can be called are marked, the longest one first", async () => {
  assert.deepEqual(marks(await show("@Ana Clara, veja com a @ana e @everyone. A @Bia não está.")), [
    "@Ana Clara",
    "@ana",
    "@everyone",
  ]);
  assert.equal(!!(await show("sem ninguém, só ana@exemplo.com")), false);
  assert.equal(!!(await show("@Ana", [])), false);
  assert.equal(!!(await show("`@Ana` é código")), false);
});

test("the copy has every word of the box, so each mark falls on its name", async () => {
  const text = "  @Ana\n\nduas  linhas, e uma vazia\n";
  const box = await show(text);
  assert.equal(box?.textContent, `${text}​`);
  assert.equal(box?.getAttribute("aria-hidden"), "true");
});

test("it scrolls with the box", async () => {
  const box = (await show("@Ana\n".repeat(40)))!;
  const field = document.querySelector("textarea")!;
  field.scrollTop = 120;
  field.dispatchEvent(new Event("scroll"));
  assert.equal(box.scrollTop, 120);
  assert.ok(box.hasAttribute("data-faded"));
});

test("no box for words has a height a person can't drag", () => {
  const src = new URL("../src/", import.meta.url);
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".tsx")) continue;
    for (const [field] of readFileSync(new URL(file, src), "utf8").matchAll(/<textarea[\s\S]*?\/>/g))
      assert.doesNotMatch(field, /!h-|h-\S+!/, `${file}: an !important height cancels the corner that resizes it`);
  }
});

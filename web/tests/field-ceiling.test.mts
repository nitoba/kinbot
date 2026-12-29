// The field stops growing where the stylesheet says (168 px on a phone), and at the caller's height where it says nothing.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { moduleEnv } from "./harness.mts";

Object.defineProperty(globalThis, "CSS", { configurable: true, value: { supports: () => true } });
const env = await moduleEnv<{ fitField: (field: HTMLTextAreaElement, max: number) => void }>(
  "field-ceiling",
  (path) => `export { fitField } from ${path("components/kinbot/composer/ComposerShell.tsx")};`,
);
after(() => env.close());

test("the stylesheet's ceiling wins; without one the caller's is written", () => {
  const look = window.getComputedStyle;
  const field = (maxHeight: string) => {
    window.getComputedStyle = (() => ({ maxHeight })) as unknown as typeof getComputedStyle;
    const made = document.createElement("textarea");
    env.mod.fitField(made, 200);
    window.getComputedStyle = look;
    return made.style.maxHeight;
  };
  assert.equal(field("168px"), "");
  assert.equal(field("none"), "200px");
});

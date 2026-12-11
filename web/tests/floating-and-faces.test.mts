// What floats is never cut (a menu opens in the browser's top layer), and overlapping faces are cut out by their own
// outline, in the colour of the row behind them. Never `assert.equal` on a DOM node: a failing one prints the whole tree.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv<{
  Menu: unknown;
  AlwaysPopover: unknown;
  FaceStack: unknown;
  installOverlayExit: () => () => void;
}>(
  "floating-and-faces",
  (path) => `export { Menu } from ${path("components/ui.tsx")};
             export { AlwaysPopover } from ${path("components/kinbot/AlwaysPopover.tsx")};
             export { FaceStack } from ${path("components/kinbot/FaceStack.tsx")};
             export { installOverlayExit } from ${path("lib/kinbot/overlayExit.ts")};`,
);
const { h, mod } = env;
const proto = env.window.HTMLElement.prototype as unknown as { showPopover?: () => void };
const original = proto.showPopover;
afterEach(async () => {
  await env.unmount();
  proto.showPopover = original;
});
after(() => env.close());

const css = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const components = new URL("../src/components/", import.meta.url);
const sources = readdirSync(components, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".tsx"))
  .map((file) => ({ file, text: readFileSync(new URL(file.replaceAll("\\", "/"), components), "utf8") }));

test("a menu opens in the top layer, where no panel around it can cover or clip it", async () => {
  const shown: string[] = [];
  proto.showPopover = function (this: HTMLElement) {
    shown.push(`${this.getAttribute("role")} ${this.getAttribute("popover")}`);
  };
  const menu = h(mod.Menu, { items: [{ label: "Open computer" }], x: 10, y: 10, onClose() {} });
  await env.mount(h("div", { className: "kin-lit", style: { overflow: "hidden" } }, menu));
  const choices = [{ label: "Always", detail: "", icon: null, onSelect() {} }];
  await env.render(h(mod.AlwaysPopover, { choices, anchor: new env.window.DOMRect(), onClose() {} }));
  assert.deepEqual(shown, ["menu manual", "menu manual"]);
});

test("a browser without the top layer still gets its menu", async () => {
  proto.showPopover = undefined;
  await env.mount(h(mod.Menu, { items: [{ label: "Open computer" }], x: 10, y: 10, onClose() {} }));
  const menu = document.querySelector(".app-menu")!;
  assert.equal(menu.textContent, "Open computer");
  assert.ok(!menu.hasAttribute("popover"));
});

test("a menu that leaves can still fade: a closed popover would not be drawn", async () => {
  const stop = mod.installOverlayExit();
  const menu = document.createElement("div");
  menu.className = "app-menu";
  menu.setAttribute("popover", "manual");
  document.body.append(menu);
  menu.remove();
  await new Promise((resolve) => setTimeout(resolve, 20));
  stop();
  assert.ok(menu.hasAttribute("data-exiting"));
  assert.ok(!menu.hasAttribute("popover"));
  menu.remove();
});

test("every menu drawn over the page goes to the top layer", () => {
  const menus = sources.filter(({ text }) => /className="app-menu /.test(text));
  assert.ok(menus.length >= 2);
  for (const { file, text } of menus) assert.match(text, /useTopLayer\(/, file);
});

test("each overlapping face but the first is cut out by the outline of what it draws", async () => {
  const faces = ["a", "b", "c"].map((key) => ({ key, face: h("i", {}, key) }));
  await env.mount(h(mod.FaceStack, { faces, overlap: 5, surface: "sidebar" }));
  const wraps = [...document.querySelectorAll<HTMLElement>(".kin-member-face")];
  const id = document.querySelector(".kin-face-stack filter")!.id;
  assert.deepEqual(
    wraps.map((face) => face.style.filter.replaceAll('"', "")),
    ["", `url(#${id})`, `url(#${id})`],
  );
  assert.ok(wraps.every((face) => !face.className.includes("rounded") && !face.style.boxShadow));
  // The filter is inside the row, so its colours are the row's.
  assert.ok(document.querySelector(".kin-face-stack .kin-face-cut-tint"));
});

test("the cut takes the row's background in every state, and no face wears a round ring", () => {
  const sidebar = css("sidebar.css");
  assert.match(sidebar, /\.kin-face-cut-base \{\s*flood-color: var\(--face-ring-base, var\(--face-badge-ring\)\)/);
  assert.match(sidebar, /\.kin-face-cut-tint \{\s*flood-color: var\(--face-ring-tint, transparent\)/);
  assert.doesNotMatch(/\.kin-member-face \{[^}]*\}/.exec(sidebar)![0], /border-radius|box-shadow/);
  const foundations = css("foundations.css");
  for (const state of [/\.bg-active \{\s*--face-ring-tint/, /\.hover\\:bg-hover:hover \{\s*--face-ring-tint/])
    assert.match(foundations, state);
  for (const { file, text } of sources)
    assert.doesNotMatch(text, /boxShadow: "0 0 0 [\d.]+px var\(--bg-/, `${file}: use FaceStack`);
});

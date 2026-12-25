// At the larger text sizes the page is zoomed: what is measured on the screen has to be turned into the page's own pixels
// before a style uses it, or a menu opens past the edge (it did, at 125 %, on a phone).
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("page-units", (path) =>
  [
    `export { placePopup } from ${path("components/kinbot/Popup.tsx")};`,
    `export { pageInSight, pagePoint, pageRect, pageWindow } from ${path("lib/kinbot/pageUnits.ts")};`,
  ].join("\n"),
);
const { placePopup, pageInSight, pagePoint, pageRect, pageWindow } = env.mod as any;
after(() => env.close());

const own = (target: object, values: object) => {
  for (const [name, value] of Object.entries(values))
    Object.defineProperty(target, name, { value, configurable: true, writable: true });
};
const phone = (zoom: number | undefined, keyboard = 0) => {
  own(document.documentElement, { currentCSSZoom: zoom });
  own(window, {
    innerWidth: 360,
    innerHeight: 800,
    visualViewport: { offsetLeft: 0, offsetTop: 0, width: 360, height: 800 - keyboard },
  });
};
const trigger = { left: 260, right: 350, top: 400, bottom: 440, width: 90, height: 40 };

test("a popup opened from the right edge of a phone stays on it, whatever the text size", () => {
  for (const zoom of [1, 1.1, 1.25]) {
    phone(zoom);
    const at = placePopup(pageRect(trigger), { width: 200, height: 160 }, pageWindow());
    assert.ok((at.left + 200) * zoom <= 360, `${zoom}: ends at ${(at.left + 200) * zoom}`);
    assert.ok(Math.abs(at.top * zoom - 440) < 12, `${zoom}: starts at ${at.top * zoom}, under its button`);
  }
});

test("a pointer, and what the keyboard leaves in sight, are in the page's pixels too", () => {
  phone(1.25, 300);
  assert.deepEqual(pagePoint({ x: 100, y: 250 }), { x: 80, y: 200 });
  assert.deepEqual(pageInSight(), { left: 0, top: 0, width: 288, height: 400 });
});

test("a browser that doesn't say its zoom measures in the page's pixels: nothing is turned", () => {
  phone(undefined);
  assert.deepEqual(pageRect(trigger), trigger);
  assert.deepEqual(pageWindow(), { width: 360, height: 800 });
});

// The strip every sideways row uses (components/kinbot/ScrollStrip.tsx): its sums, and how it answers the wheel, a mouse
// drag, the arrow keys, its arrows and a choice. happy-dom lays nothing out, so the test gives the boxes.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("scroll-strip", (path) =>
  [
    `export { ScrollStrip } from ${path("components/kinbot/ScrollStrip.tsx")};`,
    `export { Segmented } from ${path("components/kinbot/Segmented.tsx")};`,
    `export { pageLeft, revealLeft, stripEdges, wheelLeft } from ${path("lib/kinbot/scrollStrip.ts")};`,
  ].join("\n"),
);
globalThis.MutationObserver = env.window.MutationObserver;
const { h, mod } = env;
const { ScrollStrip, Segmented, pageLeft, revealLeft, stripEdges, wheelLeft } = mod as any;
afterEach(() => env.unmount());
after(() => env.close());

const at = (scrollLeft: number) => ({ scrollLeft, clientWidth: 300, scrollWidth: 800 });

test("a side has more only when something is out of view there", () => {
  assert.deepEqual(stripEdges(at(0)), { start: false, end: true });
  assert.deepEqual(stripEdges(at(200)), { start: true, end: true });
  assert.deepEqual(stripEdges(at(500)), { start: true, end: false });
  assert.deepEqual(stripEdges({ scrollLeft: 0.4, clientWidth: 300, scrollWidth: 300.6 }), { start: false, end: false });
});

test("an item comes into view with room beside it, and one in view stays put", () => {
  assert.equal(revealLeft(at(0), { left: 350, width: 80 }), 178);
  assert.equal(revealLeft(at(400), { left: 300, width: 80 }), 252);
  assert.equal(revealLeft(at(100), { left: 200, width: 80 }), 100);
  assert.equal(revealLeft(at(0), { left: 720, width: 80 }), 500, "never past the end");
  assert.equal(revealLeft(at(500), { left: 0, width: 80 }), 0);
});

test("the wheel stops taking the page's scroll at the ends", () => {
  assert.equal(wheelLeft(at(0), 120), 120);
  assert.equal(wheelLeft(at(450), 120), 500);
  assert.equal(wheelLeft(at(500), 120), null);
  assert.equal(wheelLeft(at(0), -120), null);
});

test("an arrow goes most of a view, within the row", () => {
  assert.equal(pageLeft(at(0), 1), 225);
  assert.equal(pageLeft(at(400), 1), 500);
  assert.equal(pageLeft(at(100), -1), 0);
});

/** Ten 80 px chips in a 300 px row. */
async function strip(chosen = 0, onPick: (index: number) => void = () => {}) {
  const real = env.window.HTMLElement.prototype.getBoundingClientRect;
  env.window.HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const row = this.closest<HTMLElement>(".kin-strip-row");
    if (!this.dataset.n || !row) return new env.window.DOMRect(0, 0, 300, 40);
    return new env.window.DOMRect(Number(this.dataset.n) * 80 - row.scrollLeft, 0, 80, 40);
  };
  for (const [key, value] of [
    ["clientWidth", 300],
    ["scrollWidth", 800],
  ] as const)
    Object.defineProperty(env.window.HTMLElement.prototype, key, { configurable: true, value });
  const view = (pressed: number) =>
    h(
      ScrollStrip,
      { role: "group", "aria-label": "Filters", className: "mine", outer: "place" },
      ...Array.from({ length: 10 }, (_, n) =>
        h("button", { key: n, "data-n": n, "aria-pressed": n === pressed, onClick: () => onPick(n) }, `chip ${n}`),
      ),
    );
  await env.mount(view(chosen));
  const row = document.querySelector<HTMLElement>(".kin-strip-row")!;
  row.scrollTo = ((to: ScrollToOptions) => {
    row.scrollLeft = to.left!;
    row.dispatchEvent(new env.window.Event("scroll"));
  }) as typeof row.scrollTo;
  return {
    row,
    frame: document.querySelector<HTMLElement>(".kin-strip")!,
    chip: (n: number) => row.querySelector<HTMLElement>(`[data-n="${n}"]`)!,
    choose: (n: number) => env.render(view(n)),
    done: () => (env.window.HTMLElement.prototype.getBoundingClientRect = real),
  };
}

test("the row keeps its own role, label and class; the box around it takes the placing class", async () => {
  const { row, frame, done } = await strip();
  assert.equal(row.getAttribute("role"), "group");
  assert.equal(row.getAttribute("aria-label"), "Filters");
  assert.ok(row.classList.contains("mine") && frame.classList.contains("place"));
  for (const arrow of frame.querySelectorAll(".kin-strip-arrow")) {
    assert.equal(arrow.getAttribute("aria-hidden"), "true");
    assert.equal(arrow.getAttribute("tabindex"), "-1");
  }
  done();
});

test("it opens with the chosen chip in view, and a new choice comes into view", async () => {
  const { row, choose, done } = await strip(6);
  assert.equal(row.scrollLeft, 308);
  await choose(0);
  await env.act(env.flush);
  assert.equal(row.scrollLeft, 0);
  done();
});

test("the arrows show on the side with more, and move the row", async () => {
  const { row, frame, done } = await strip();
  assert.ok(!frame.hasAttribute("data-start") && frame.hasAttribute("data-end"));
  await env.click(frame.querySelector('[data-way="end"]'));
  assert.equal(row.scrollLeft, 225);
  assert.ok(frame.hasAttribute("data-start") && frame.hasAttribute("data-end"));
  done();
});

test("the wheel scrolls it sideways and leaves the page alone until the end", async () => {
  const { row, done } = await strip();
  const wheel = (deltaY: number) => {
    const event = new env.window.WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true });
    row.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(wheel(100), true);
  assert.equal(row.scrollLeft, 100);
  assert.equal(wheel(900), true);
  assert.equal(wheel(100), false);
  done();
});

test("a mouse drag moves it and doesn't press the chip it ends on; a plain click does", async () => {
  const picked: number[] = [];
  const { row, chip, done } = await strip(0, (n) => picked.push(n));
  const point = (type: string, clientX: number) =>
    env.act(async () => {
      chip(2).dispatchEvent(
        new env.window.PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: "mouse", button: 0, clientX }),
      );
    });
  await point("pointerdown", 200);
  await point("pointermove", 120);
  assert.equal(row.scrollLeft, 80);
  await point("pointerup", 120);
  await env.click(chip(2));
  assert.deepEqual(picked, [], "the drag's own click");
  await point("pointerdown", 200);
  await point("pointermove", 202);
  await point("pointerup", 202);
  await env.click(chip(2));
  assert.deepEqual(picked, [2]);
  done();
});

test("the arrow keys walk the chips and bring each into view", async () => {
  const { row, chip, done } = await strip();
  const key = (n: number, name: string) =>
    env.act(async () => {
      chip(n).dispatchEvent(new env.window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
    });
  await env.act(async () => chip(0).focus());
  await key(0, "ArrowRight");
  assert.ok(document.activeElement === chip(1));
  await key(1, "End");
  assert.ok(document.activeElement === chip(9));
  assert.equal(row.scrollLeft, 500);
  await key(9, "Home");
  assert.ok(document.activeElement === chip(0));
  assert.equal(row.scrollLeft, 0);
  done();
});

test("a segmented control sits in a strip, its tabs on one line", async () => {
  await env.mount(
    h(Segmented, {
      label: "Filter",
      value: "a",
      onChange: () => {},
      className: "place",
      items: [
        { id: "a", label: "Everything there is" },
        { id: "b", label: "Approvals" },
      ],
    }),
  );
  const frame = document.querySelector(".kin-strip.place")!;
  assert.ok(frame.querySelector('.kin-strip-row > [role="tablist"]'));
  for (const tab of frame.querySelectorAll('[role="tab"]')) assert.ok(tab.classList.contains("whitespace-nowrap"));
});

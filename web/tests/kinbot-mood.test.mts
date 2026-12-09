// Kinbot's moods and the eyes that follow the pointer (components/kinbot/KinbotMark.tsx, lib/kinbot/kinbotMood.ts). The mark
// without a `mood` must be exactly what the sidebar and the favicon already had: its markup is pinned by hash (taken from the
// mark before the moods existed, with the render's id counter normalised).
// Never `assert.equal` on a DOM node: a failing one prints the whole tree.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";
import { gazeOffset, GAZE_MAX, KINBOT_MOODS, lampFor } from "../src/lib/kinbot/kinbotMood.ts";

const env = await moduleEnv<{ KinbotMark: unknown }>(
  "kinbot-mood",
  (path) => `export { KinbotMark } from ${path("components/kinbot/KinbotMark.tsx")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(() => env.unmount());

const svg = () => document.querySelector<SVGElement>("svg.kin-logo")!;
const digest = () =>
  createHash("sha256")
    .update(svg().outerHTML.replace(/_r_[0-9a-z]+_/g, "ID"))
    .digest("hex")
    .slice(0, 16);

test("with no mood the mark's markup is the one it always had", async () => {
  const pinned = [
    [{ size: 64, state: "ok" }, "eac52e0678c53d40"],
    [{ size: 16, state: "down" }, "2f8f22ff95cebaca"],
    [{ size: 104, state: "working" }, "5349aa5f2e1c2d6b"],
  ] as const;
  for (const [props, hash] of pinned) {
    await env.mount(h(mod.KinbotMark, props));
    assert.ok(digest() === hash, `${props.size} px, ${props.state}`);
    assert.ok(svg().getAttribute("data-mood") === null);
    await env.unmount();
  }
});

test("a mood is on the SVG, with the pieces it draws", async () => {
  for (const mood of KINBOT_MOODS) {
    await env.mount(h(mod.KinbotMark, { size: 104, mood }));
    assert.ok(svg().getAttribute("data-mood") === mood, mood);
    assert.ok(svg().querySelectorAll(".kin-logo-gaze").length === 2, "an eye group each, so the gaze can move");
    assert.ok(svg().querySelectorAll(".kin-logo-arc").length === 2, "the happy arcs");
    assert.ok(svg().querySelectorAll(".kin-logo-brow").length === 2, "the brows");
    assert.ok(svg().querySelectorAll(".kin-logo-round").length === 2, "the round eyes");
    assert.ok(svg().querySelector(".kin-logo-grin") && svg().querySelector(".kin-logo-o"), "the mouths");
    assert.ok(svg().querySelectorAll(".kin-logo-eye").length === 2, "the eyes still blink on their own");
    await env.unmount();
  }
});

test("the lamp is the state's, and a mood asks for it only on an open link", () => {
  assert.equal(lampFor("thinking"), "working");
  assert.equal(lampFor("celebrate"), "working");
  assert.equal(lampFor("oops"), "reconnecting");
  assert.equal(lampFor("happy"), "ok");
  assert.equal(lampFor("happy", "working"), "working");
  assert.equal(lampFor("thinking", "down"), "down");
  assert.equal(lampFor("celebrate", "reconnecting"), "reconnecting");
});

test("the gaze goes toward the pointer, a few pixels at most, and rests on the face", () => {
  assert.deepEqual(gazeOffset(0, 0), { x: 0, y: 0 });
  const right = gazeOffset(1000, 0);
  assert.ok(Math.abs(right.x - GAZE_MAX) < 1e-9 && right.y === 0);
  const diagonal = gazeOffset(-300, -300);
  assert.ok(diagonal.x < 0 && diagonal.y < 0);
  assert.ok(Math.hypot(diagonal.x, diagonal.y) <= GAZE_MAX + 1e-9);
  assert.ok(Math.hypot(...(Object.values(gazeOffset(30, 0)) as [number, number])) < GAZE_MAX);
});

const define = (key: string, value: unknown) =>
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

/** Animation frames the test runs by hand. Returns what was asked and the way back. */
function stubFrames() {
  const frames: (() => void)[] = [];
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  define("requestAnimationFrame", (run: () => void) => frames.push(run));
  define("cancelAnimationFrame", () => {});
  return {
    frames,
    restore: () => {
      define("requestAnimationFrame", raf);
      define("cancelAnimationFrame", caf);
    },
  };
}
const pointerAt = (x: number, y: number) =>
  env.window.dispatchEvent(Object.assign(new env.window.Event("pointermove"), { clientX: x, clientY: y }));

test("a mark that follows moves its eyes once a frame, and lets go when it leaves", async () => {
  const { frames, restore } = stubFrames();
  try {
    await env.mount(h(mod.KinbotMark, { size: 104, mood: "idle", follow: true }));
    svg().getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect;
    pointerAt(900, 50);
    pointerAt(950, 50);
    assert.ok(frames.length === 1, "two moves in a frame ask for one paint");
    frames.shift()!();
    assert.ok(svg().style.getPropertyValue("--gaze-x") === `${GAZE_MAX.toFixed(2)}px`);
    assert.ok(Number(svg().style.getPropertyValue("--gaze-y").replace("px", "")) === 0);
    await env.unmount();
    pointerAt(1, 1);
    assert.ok(frames.splice(0).length === 0, "gone: a move asks for nothing");
  } finally {
    restore();
  }
});

test("a mark with no mood doesn't follow, even when asked", async () => {
  const { frames, restore } = stubFrames();
  try {
    await env.mount(h(mod.KinbotMark, { size: 104, follow: true }));
    pointerAt(400, 20);
    assert.ok(frames.length === 0);
  } finally {
    restore();
  }
});

test("under reduced motion the eyes stay where they are", async () => {
  const { frames, restore } = stubFrames();
  const match = env.window.matchMedia;
  env.window.matchMedia = ((query: string) => ({
    ...match.call(env.window, query),
    matches: query.includes("reduce"),
  })) as typeof match;
  try {
    await env.mount(h(mod.KinbotMark, { size: 104, mood: "idle", follow: true }));
    pointerAt(400, 20);
    assert.ok(frames.length === 0);
  } finally {
    restore();
    env.window.matchMedia = match;
  }
});

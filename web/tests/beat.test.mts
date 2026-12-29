// What moves while bots work steps together, so all of it costs the graphics card what one costs, and waits behind another window.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv<{
  BEAT_MS: number;
  keepBeat: () => void;
  nextBeat: (at: number, beats?: number) => number;
}>("beat", (path) => `export { BEAT_MS, keepBeat, nextBeat } from ${path("lib/kinbot/beat.ts")};`);
after(() => env.close());
const { BEAT_MS, keepBeat, nextBeat } = env.mod;

const timeline = { currentTime: 0 };
/** How far off a multiple of `step` a moment is. */
const off = (at: number, step = BEAT_MS) => Math.abs(at / step - Math.round(at / step));

class Effect {
  target: Element;
  pseudoElement: string | null;
  timing: { duration: number; delay: number; easing: string };
  constructor(target: Element, pseudoElement: string | null, duration: number, delay: number) {
    this.target = target;
    this.pseudoElement = pseudoElement;
    this.timing = { duration, delay, easing: "linear" };
  }
  getComputedTiming() {
    return this.timing;
  }
  updateTiming(next: object) {
    Object.assign(this.timing, next);
  }
}
Object.defineProperty(globalThis, "KeyframeEffect", { configurable: true, value: Effect });

type Running = {
  animationName: string;
  effect: Effect;
  timeline: typeof timeline;
  startTime: number | null;
  held: number;
  readonly currentTime: number;
  pause(): void;
};
const running: Running[] = [];
function animation(name: string, duration: number, { delay = 0, startTime = 0, pseudo = "" } = {}) {
  const target = document.createElement("i");
  document.body.append(target);
  const made: Running = {
    animationName: name,
    effect: new Effect(target, pseudo || null, duration, delay),
    timeline,
    startTime,
    held: 0,
    get currentTime() {
      return this.startTime === null ? this.held : timeline.currentTime - this.startTime;
    },
    pause() {
      this.held = this.currentTime;
      this.startTime = null;
    },
  };
  target.getAnimations = () => [made as unknown as Animation];
  running.push(made);
  const event = new env.window.Event("animationstart", { bubbles: true });
  Object.assign(event, { animationName: name, pseudoElement: pseudo });
  target.dispatchEvent(event as unknown as Event);
  return made;
}

test("the next beat is after now, and a half beat is between two", () => {
  assert.ok(nextBeat(1000) > 1000 && nextBeat(1000) <= 1000 + BEAT_MS);
  assert.ok(off(nextBeat(1000)) < 1e-6);
  assert.ok(off(nextBeat(1000, 0.5), BEAT_MS / 2) < 1e-6);
  assert.ok(nextBeat(nextBeat(1000)) - nextBeat(1000) > BEAT_MS * 0.9);
});

test("animations that start at any moment step together; others and short ones are left alone", () => {
  document.getAnimations = () => running as unknown as Animation[];
  document.hasFocus = () => true;
  keepBeat();
  timeline.currentTime = 5000;
  const light = animation("kin-cmp-round", 4000, { startTime: 4987 });
  const face = animation("kin-face-rock", 2500, { startTime: 4321, delay: -777 });
  const words = animation("shimmer", 2400, { startTime: 4999, pseudo: "::before" });
  for (const one of [light, face, words]) {
    const { duration, delay, easing } = one.effect.timing;
    const steps = Number(/^steps\((\d+)\)$/.exec(easing)?.[1]);
    assert.ok(Math.abs(duration / steps - BEAT_MS) < 1e-6, one.animationName);
    assert.ok(off(one.startTime! + delay) < 1e-6, one.animationName);
  }
  assert.equal(animation("kin-tab-in", 2000, { startTime: 4990 }).effect.timing.easing, "linear");
  assert.equal(animation("kin-face-rock", 143, { startTime: 4990 }).effect.timing.easing, "linear");
});

test("behind another window they wait, and go on from where they were, still together", () => {
  const [light, face] = running;
  timeline.currentTime = 6000;
  const at = light.currentTime;
  document.hasFocus = () => false;
  window.dispatchEvent(new env.window.Event("focus") as unknown as Event);
  assert.equal(light.startTime, null);
  assert.equal(
    animation("kin-cmp-aura", 3200, { startTime: 5990 }).startTime,
    null,
    "one that starts meanwhile waits too",
  );
  timeline.currentTime = 9000;
  document.hasFocus = () => true;
  window.dispatchEvent(new env.window.Event("focus") as unknown as Event);
  assert.ok(Math.abs(light.currentTime - at) <= BEAT_MS);
  assert.ok(off(light.startTime!) < 1e-6);
  assert.ok(off(face.startTime! + face.effect.timing.delay) < 1e-6);
});

test("a click that lands in a frame brings them back at the next move of the pointer", () => {
  const [light] = running;
  document.hasFocus = () => false;
  window.dispatchEvent(new env.window.Event("focus") as unknown as Event);
  assert.equal(light.startTime, null);
  document.hasFocus = () => true;
  document.dispatchEvent(new env.window.Event("pointermove") as unknown as Event);
  assert.notEqual(light.startTime, null);
});

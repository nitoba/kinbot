// A face at rest costs nothing: no frame is asked for between blinks, and none at all when it is still, out of view, in a
// hidden page or behind another window. The page's clock, its frames and its timers are played by hand here.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

type Point = { x: number; y: number };
type Gaze = { read: () => Point | null; subscribe: (moved: () => void) => () => void };
type Props = { shape: string; fill: string; size: number; state: string; still?: boolean; gaze?: Gaze };
type Player = { update: (props: Props) => void; destroy: () => void };

const env = await moduleEnv<{
  AvatarPlayer: new (svg: SVGSVGElement, props: Props) => Player;
  caretGaze: (field: () => HTMLTextAreaElement | null) => Gaze;
}>(
  "avatar-rest",
  (path) => `export { AvatarPlayer } from ${path("components/avatarPlayer.ts")};
             export { caretGaze } from ${path("lib/kinbot/caret.ts")};`,
);
after(() => env.close());

let now = 0;
let ids = 0;
let hidden = false;
let focused = true;
let frames: { id: number; run: (ms: number) => void }[] = [];
let timers: { id: number; at: number; run: () => void }[] = [];
let seen: ((entries: { target: Element; isIntersecting: boolean }[]) => void) | undefined;
let asked = 0;
const real = { setTimeout, clearTimeout, requestAnimationFrame, cancelAnimationFrame };
const realNow = performance.now;
/** The harness's globals are read-only, so each is defined again. */
const put = (values: object) => {
  for (const [name, value] of Object.entries(values))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
};

const setTimer = (run: () => void, wait = 0) => {
  timers.push({ id: ++ids, at: now + wait, run });
  return ids;
};
const clearTimer = (id: number) => void (timers = timers.filter((timer) => timer.id !== id));
beforeEach(() => {
  frames = [];
  timers = [];
  asked = 0;
  performance.now = () => now;
  put({
    setTimeout: setTimer,
    clearTimeout: clearTimer,
    requestAnimationFrame: (run: (ms: number) => void) => {
      asked++;
      frames.push({ id: ++ids, run });
      return ids;
    },
    cancelAnimationFrame: (id: number) => void (frames = frames.filter((frame) => frame.id !== id)),
  });
  Object.assign(env.window, { setTimeout: setTimer, clearTimeout: clearTimer });
});
Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
document.hasFocus = () => focused;
env.window.matchMedia = (() => ({
  matches: false,
  addEventListener() {},
})) as unknown as typeof matchMedia;
const Observer = class {
  constructor(run: typeof seen) {
    seen = run;
  }
  observe() {}
  unobserve() {}
};
put({ IntersectionObserver: Observer });
Object.assign(env.window, { IntersectionObserver: Observer });

/** Lets the page live for a while on a 60 Hz screen. Returns how many frames were asked for. */
function live(ms: number) {
  const before = asked;
  const end = now + ms;
  while (now < end) {
    now += 1000 / 60;
    for (const timer of timers.filter((one) => one.at <= now)) {
      clearTimer(timer.id);
      timer.run();
    }
    const due = frames;
    frames = [];
    for (const frame of due) frame.run(now);
  }
  return asked - before;
}

const players: Player[] = [];
let reads = 0;
function face(props: Partial<Props> = {}) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.getBoundingClientRect = () => {
    reads++;
    return { left: 0, top: 0, width: 64, height: 64 } as DOMRect;
  };
  document.body.append(svg);
  const full = { shape: "ball", fill: "#3fa7d6", size: 64, state: "idle", ...props };
  const player = new env.mod.AvatarPlayer(svg, full);
  players.push(player);
  seen!([{ target: svg, isIntersecting: true }]);
  const eyes = () => [...svg.querySelectorAll("mask path")].map((eye) => eye.getAttribute("d")).join(" ");
  return { svg, eyes, set: (next: Partial<Props>) => player.update({ ...full, ...next }) };
}
afterEach(async () => {
  for (const player of players.splice(0)) player.destroy();
  put(real);
  performance.now = realNow;
  hidden = false;
  focused = true;
  document.body.replaceChildren();
});

test("an idle face asks for no frame until it blinks, blinks in a few, and rests again", () => {
  const { eyes, svg } = face();
  const open = eyes();
  assert.equal(live(900), 0, "the first blink is a second away at the soonest");
  let shut = 0;
  let quiet = 0;
  let total = 0;
  for (let i = 0; i < 600; i++) {
    const count = live(1000 / 60);
    total += count;
    if (!count) quiet++;
    if (eyes() !== open) shut++;
  }
  assert.ok(shut > 0, "it blinked");
  assert.ok(total < 60, `ten seconds took ${total} frames`);
  assert.ok(quiet > 540);
  assert.match(svg.style.animation, /kin-face-breathe/, "it breathes in CSS meanwhile");
});

test("a small idle face wears no sway nobody could see", () => {
  assert.equal(face({ size: 28 }).svg.style.animation, "");
});

test("still holds one pose, whatever happens to it", () => {
  const { eyes, svg, set } = face({ still: true });
  const open = eyes();
  move(900);
  assert.equal(live(8000), 0);
  assert.equal(eyes(), open);
  assert.equal(svg.style.animation, "");
  set({ still: true, state: "sad" });
  assert.equal(live(1000), 0, "a new state is drawn at once, held");
  assert.notEqual(eyes(), open);
});

test("a change of state is acted out and then rests; a state that loops keeps going, and stops with it", () => {
  const { eyes, set } = face();
  const open = eyes();
  set({ state: "sad" });
  assert.ok(live(300) > 10, "it moves there");
  assert.notEqual(eyes(), open);
  live(1500);
  assert.equal(live(5000), 0, "sad doesn't blink: nothing at all");
  set({ state: "thinking" });
  live(1000);
  const looping = live(1000);
  assert.ok(looping > 20 && looping <= 32, `${looping} frames a second`);
  set({ state: "sad" });
  live(2000);
  assert.equal(live(5000), 0);
});

test("a crowd at work shares one slow pace", () => {
  for (let i = 0; i < 12; i++) face({ state: "thinking" });
  live(1000);
  const shared = live(1000);
  assert.ok(shared > 8 && shared <= 16, `${shared} frames for twelve faces`);
});

test("a hidden page asks for nothing, and it goes on when it is back", () => {
  face({ state: "thinking" });
  live(500);
  hidden = true;
  document.dispatchEvent(new env.window.Event("visibilitychange") as unknown as Event);
  assert.equal(live(5000), 0);
  assert.equal(timers.length, 0);
  hidden = false;
  document.dispatchEvent(new env.window.Event("visibilitychange") as unknown as Event);
  assert.ok(live(1000) > 20);
});

test("behind another window an idle face rests whole and a working one slows down", () => {
  const idle = face();
  focused = false;
  window.dispatchEvent(new env.window.Event("blur") as unknown as Event);
  live(1000);
  assert.equal(live(8000), 0);
  assert.equal(idle.svg.style.animation, "", "it stops breathing too");
  face({ state: "thinking" });
  live(1000);
  assert.ok(live(1000) <= 16);
  focused = true;
  window.dispatchEvent(new env.window.Event("focus") as unknown as Event);
  assert.match(idle.svg.style.animation, /kin-face-breathe/);
});

test("the T3 edition's sky settles too, and moves for as long as it works", () => {
  const { set } = face({ shape: "t3" });
  live(5000);
  set({ shape: "t3", state: "sad" });
  live(6000);
  assert.equal(live(5000), 0);
  set({ shape: "t3", state: "working" });
  live(3000);
  assert.ok(live(1000) > 20);
});

test("out of view, nothing", () => {
  const { svg } = face({ state: "thinking" });
  live(500);
  seen!([{ target: svg, isIntersecting: false }]);
  live(100);
  assert.equal(live(3000), 0);
});

const move = (x: number) =>
  window.dispatchEvent(new env.window.PointerEvent("pointermove", { clientX: x, clientY: 30 }) as unknown as Event);
test("the eyes follow the pointer while it moves and settle on it", () => {
  const { eyes } = face({ state: "curious" });
  const open = eyes();
  move(60);
  assert.ok(live(200) > 5);
  assert.notEqual(eyes(), open);
  const before = asked;
  live(900);
  assert.ok(asked - before < 54, "it stops asking once the eyes are there");
});

test("the caret is measured when it moves, once for every face, and never in between", () => {
  const field = document.createElement("textarea");
  document.body.append(field);
  let boxes = 0;
  let styles = 0;
  field.getBoundingClientRect = () => {
    boxes++;
    return { left: 200, top: 40, width: 300, height: 40 } as DOMRect;
  };
  const look = globalThis.getComputedStyle;
  globalThis.getComputedStyle = ((el: Element) => {
    styles++;
    return look(el);
  }) as typeof getComputedStyle;
  field.focus();
  const gaze = env.mod.caretGaze(() => field);
  for (let i = 0; i < 3; i++) face({ gaze });
  field.dispatchEvent(new env.window.Event("input", { bubbles: true }) as unknown as Event);
  live(600);
  assert.equal(boxes, 1);
  assert.equal(styles, 1);
  const bodies = document.body.childElementCount;
  for (let i = 0; i < 20; i++) {
    field.value += "a";
    field.dispatchEvent(new env.window.Event("input", { bubbles: true }) as unknown as Event);
    live(50);
  }
  assert.equal(boxes, 1, "typing doesn't move the field");
  assert.equal(styles, 1);
  assert.equal(document.body.childElementCount, bodies, "one copy stays mounted");
  reads = 0;
  live(1000);
  assert.ok(reads <= 9, `${reads} reads of a face's place in a second of settling`);
  globalThis.getComputedStyle = look;
  for (const player of players.splice(0)) player.destroy();
  assert.equal(document.body.childElementCount, bodies - 1, "and leaves with the last face");
});

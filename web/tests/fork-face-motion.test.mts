// fork: a face's motion follows status transitions, once (Guide · Characters). Waiting glances, a failing face shakes
// one time and then sits still, a run that finishes gets one cheer and goes back to idle. Nothing replays on a render,
// and reduced motion drops the shake and the cheer (the badge still says it).
import assert from "node:assert/strict";
import { after, afterEach, mock, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv<{
  Avatar: unknown;
  StatusFace: unknown;
  engineState: (state: string) => string;
  shakesOnChange: (previous: string | undefined, next: string) => boolean;
  cheerOnChange: (previous: string | undefined, next: string, workedMs: number | null) => string | null;
  SHAKE_MS: number;
  CELEBRATE_AFTER_MS: number;
}>(
  "face-motion",
  (path) => `export { Avatar } from ${path("components/Avatar.tsx")};
             export { StatusFace } from ${path("components/fork/StatusFace.tsx")};
             export { engineState, shakesOnChange, cheerOnChange, SHAKE_MS } from ${path("lib/fork/faceMotion.ts")};
             export { CELEBRATE_AFTER_MS } from ${path("lib/avatarActivity.ts")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(async () => {
  mock.timers.reset();
  reduced = false;
  await env.unmount();
});

let reduced = false;
env.window.matchMedia = globalThis.matchMedia = ((media: string) => ({
  media,
  matches: reduced && media.includes("prefers-reduced-motion: reduce"),
  addEventListener() {},
  removeEventListener() {},
})) as unknown as typeof globalThis.matchMedia;

const wait = (ms: number) =>
  env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
const bot = { shape: "ball", color: "green" };
const avatar = (state: string) => h(mod.Avatar, { ...bot, size: 36, state });
const status = (value: string, extra: Record<string, unknown> = {}) =>
  h(mod.StatusFace, { bot, size: 36, status: value, ...extra });
const wrapper = () => document.querySelector<HTMLElement>(".kin-face")!;
const shaking = () => wrapper().getAttribute("data-face-shake") !== null;
const stateNow = () => wrapper().getAttribute("data-avatar-state");

test("the engine pose: waiting glances (not the bouncing alert), failed sits sad", () => {
  assert.equal(mod.engineState("waiting"), "curious");
  assert.equal(mod.engineState("notifying"), "curious");
  assert.equal(mod.engineState("failed"), "sad");
  assert.equal(mod.engineState("alerting"), "sad");
  for (const state of ["idle", "working", "thinking", "sleeping", "happy", "celebrate"])
    assert.equal(mod.engineState(state), state, `${state} keeps the engine's own`);
});

test("the pose is on the face, while data-avatar-state keeps the state the surface asked for", async () => {
  await env.mount(avatar("waiting"));
  assert.equal(stateNow(), "waiting");
  assert.equal(wrapper().getAttribute("data-avatar-pose"), "curious");
  await env.render(avatar("failed"));
  assert.equal(wrapper().getAttribute("data-avatar-pose"), "sad");
});

test("a shake is for moving into failure only", () => {
  assert.ok(mod.shakesOnChange("working", "failed"));
  assert.ok(mod.shakesOnChange("idle", "alerting"));
  assert.ok(!mod.shakesOnChange(undefined, "failed"), "a face that mounts failed does not shake");
  assert.ok(!mod.shakesOnChange("failed", "alerting"), "already failed");
  assert.ok(!mod.shakesOnChange("working", "waiting"));
});

test("a face shakes once as it fails, then stays still", async () => {
  await env.mount(avatar("working"));
  assert.ok(!shaking());
  await env.render(avatar("failed"));
  assert.ok(shaking(), "the shake starts with the change");
  await env.render(avatar("failed"));
  assert.ok(shaking(), "a re-render does not restart or stop it");
  await wait(mod.SHAKE_MS + 80);
  assert.ok(!shaking(), "one short shake, then still");
  await env.render(avatar("failed"));
  await wait(20);
  assert.ok(!shaking(), "and a later render does not shake again");
  await env.render(avatar("working"));
  await env.render(avatar("failed"));
  assert.ok(shaking(), "a new failure shakes again");
});

test("a face that is already failed on its first render does not shake", async () => {
  await env.mount(avatar("failed"));
  assert.ok(!shaking());
});

test("leaving failure cuts the shake short", async () => {
  await env.mount(avatar("idle"));
  await env.render(avatar("failed"));
  await env.render(avatar("working"));
  assert.ok(!shaking(), "the shake ends with the failure");
});

test("reduced motion: no shake, the badge still says failed", async () => {
  reduced = true;
  await env.mount(h(mod.Avatar, { ...bot, size: 36, state: "working", badge: true }));
  await env.render(h(mod.Avatar, { ...bot, size: 36, state: "failed", badge: true }));
  assert.ok(!shaking());
  assert.equal(document.querySelector(".kin-face-badge")?.getAttribute("data-kind"), "failed");
});

test("the cheer is for a run that finishes well: working to idle, once", () => {
  assert.equal(mod.cheerOnChange("working", "idle", 5_000), "happy");
  assert.equal(mod.cheerOnChange("working", "idle", mod.CELEBRATE_AFTER_MS), "celebrate");
  assert.equal(mod.cheerOnChange("working", "idle", null), "happy");
  for (const next of ["failed", "waiting", "sleeping", "working"])
    assert.equal(mod.cheerOnChange("working", next, 9e9), null, next);
  assert.equal(mod.cheerOnChange("idle", "idle", 1), null);
  assert.equal(mod.cheerOnChange(undefined, "idle", 1), null, "a face that mounts idle has nothing to cheer");
});

test("a finished run cheers, then the face goes back to idle by itself", async () => {
  await env.mount(status("working", { cheerMs: 120 }));
  assert.equal(stateNow(), "working");
  await env.render(status("idle", { cheerMs: 120 }));
  await wait(10);
  assert.equal(stateNow(), "happy", "the one-shot");
  await env.render(status("idle", { cheerMs: 120 }));
  await wait(10);
  assert.equal(stateNow(), "happy", "a re-render does not end or restart it");
  await wait(200);
  assert.equal(stateNow(), "idle", "back to idle");
  await env.render(status("idle", { cheerMs: 120 }));
  await wait(20);
  assert.equal(stateNow(), "idle", "and it does not cheer again");
});

test("a long run earns the bigger celebration", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  await env.mount(status("working", { cheerMs: 120 }));
  await env.render(status("working", { cheerMs: 120 }));
  mock.timers.setTime(1_000_000 + mod.CELEBRATE_AFTER_MS + 1);
  await env.render(status("idle", { cheerMs: 120 }));
  await wait(10);
  assert.equal(stateNow(), "celebrate");
});

test("a run that fails or waits does not cheer", async () => {
  await env.mount(status("working", { cheerMs: 120 }));
  await env.render(status("failed", { cheerMs: 120 }));
  await wait(10);
  assert.equal(stateNow(), "failed");
  await env.render(status("working", { cheerMs: 120 }));
  await env.render(status("waiting", { cheerMs: 120 }));
  await wait(10);
  assert.equal(stateNow(), "waiting");
});

test("reduced motion: no cheer", async () => {
  reduced = true;
  await env.mount(status("working", { cheerMs: 120 }));
  await env.render(status("idle", { cheerMs: 120 }));
  await wait(10);
  assert.equal(stateNow(), "idle");
});

test("a status face wears the badge its status says, and none when idle", async () => {
  await env.mount(status("waiting"));
  assert.equal(document.querySelector(".kin-face-badge")?.getAttribute("data-kind"), "waiting");
  await env.render(status("idle"));
  await wait(200);
  assert.ok(!document.querySelector(".kin-face-badge"));
  await env.render(status("working", { badge: false }));
  assert.ok(!document.querySelector(".kin-face-badge"), "badge can be left off");
});

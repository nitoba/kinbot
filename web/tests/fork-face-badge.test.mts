// fork: the status badge on a bot's face (Guide · Characters). The badge is derived from the avatar's own state, scales
// with the face, carries an accessible label and animates in and out; reduced motion keeps the badge and drops the
// animation. Driven through the real Avatar in happy-dom.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv<{
  Avatar: unknown;
  badgeForState: (state: string | null | undefined) => string | null;
  badgeDiameter: (size: number) => number;
  faceStatusOf: (status: string | null | undefined) => string;
}>(
  "face-badge",
  (path) => `export { Avatar } from ${path("components/Avatar.tsx")};
             export { badgeForState, badgeDiameter, faceStatusOf } from ${path("lib/fork/faceBadge.ts")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(() => env.unmount());

let reduced = false;
env.window.matchMedia = globalThis.matchMedia = ((media: string) => ({
  media,
  matches: reduced && media.includes("prefers-reduced-motion: reduce"),
  addEventListener() {},
  removeEventListener() {},
})) as unknown as typeof globalThis.matchMedia;
afterEach(() => {
  reduced = false;
});

const wait = (ms: number) =>
  env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
const face = (props: Record<string, unknown>) => h(mod.Avatar, { shape: "ball", color: "green", ...props });
const star = () => document.querySelector<HTMLElement>('[role="img"][aria-label="Main Bot"]');
const badge = () => document.querySelector<HTMLElement>(".kin-face-badge");

test("the badge is derived from the state that picks the pose", () => {
  for (const state of ["working", "thinking", "writing", "searching", "spawning", "orbit"])
    assert.equal(mod.badgeForState(state), "working", state);
  assert.equal(mod.badgeForState("waiting"), "waiting");
  assert.equal(mod.badgeForState("notifying"), "waiting");
  assert.equal(mod.badgeForState("sleeping"), "sleeping");
  assert.equal(mod.badgeForState("failed"), "failed");
  assert.equal(mod.badgeForState("alerting"), "failed");
  // The user typing, a sleeper waking, a cheer and rest are not statuses a face wears.
  for (const state of ["idle", "listening", "waking", "happy", "celebrate", "drowsy", undefined])
    assert.equal(mod.badgeForState(state), null, String(state));
});

test("each status draws its own badge with its accessible name", async () => {
  const names: Record<string, string> = {
    working: "Working",
    waiting: "Waiting for you",
    sleeping: "Asleep",
    failed: "Failed",
  };
  for (const [state, name] of Object.entries(names)) {
    await env.mount(face({ size: 36, state, badge: true }));
    const chip = badge();
    assert.ok(chip, `${state} has a badge`);
    assert.equal(chip.getAttribute("data-kind"), state);
    assert.equal(chip.getAttribute("role"), "img");
    assert.equal(chip.getAttribute("aria-label"), name);
    await env.unmount();
  }
});

test("a face with nothing to say, or that did not ask for a badge, wears none", async () => {
  await env.mount(face({ size: 36, state: "idle", badge: true }));
  assert.ok(!badge(), "idle: none");
  await env.render(face({ size: 36, state: "working" }));
  assert.ok(!badge(), "no badge prop: none, whatever the state");
  await env.render(face({ size: 36, state: "working", badge: false }));
  assert.ok(!badge(), "badge off");
  await env.render(face({ size: 36, state: "working", badge: null }));
  assert.ok(!badge(), "an explicit null");
});

test("the badge can be said outright, whatever the state", async () => {
  await env.mount(face({ size: 36, state: "idle", badge: "waiting" }));
  assert.equal(badge()?.getAttribute("data-kind"), "waiting");
});

test("the badge scales with the face: none below 16 px, a plain chip to 23, the glyph from 24", async () => {
  assert.equal(mod.badgeDiameter(15), 0);
  assert.equal(mod.badgeDiameter(16), 9);
  assert.equal(mod.badgeDiameter(48), 21);
  assert.equal(mod.badgeDiameter(200), 22, "capped");
  await env.mount(face({ size: 14, state: "failed", badge: true }));
  assert.ok(!badge(), "14 px: hidden");
  await env.render(face({ size: 16, state: "failed", badge: true }));
  assert.equal(badge()?.style.width, "9px");
  assert.ok(!badge()?.querySelector("svg"), "16 px: a coloured chip, no glyph");
  await env.render(face({ size: 20, state: "failed", badge: true }));
  assert.ok(!badge()?.querySelector("svg"), "20 px: still a plain chip");
  await env.render(face({ size: 23, state: "failed", badge: true }));
  assert.ok(!badge()?.querySelector("svg"), "23 px: still a chip");
  await env.render(face({ size: 24, state: "failed", badge: true }));
  assert.ok(badge()?.querySelector("svg"), "24 px: the glyph");
  await env.render(face({ size: 48, state: "failed", badge: true }));
  assert.equal(badge()?.style.width, "21px");
  assert.ok(badge()?.querySelector("svg"));
});

test("the main bot's star moves up only while a status badge owns the bottom-right", async () => {
  const raised = () => star()?.getAttribute("data-raised") !== null && star()?.style.transform !== "";
  await env.mount(face({ size: 44, role: "Main Bot" }));
  assert.ok(star(), "the star is there");
  assert.ok(!raised(), "no status badge: the star keeps its place");
  await env.render(face({ size: 44, role: "Main Bot", state: "idle", badge: true }));
  assert.ok(!badge());
  assert.ok(!raised(), "a face that may wear a badge but shows none keeps the star down");
  await env.render(face({ size: 44, role: "Main Bot", state: "working", badge: true }));
  assert.ok(badge());
  assert.ok(raised(), "a badge showing: the star slides up");
  await env.render(face({ size: 44, role: "Main Bot", state: "idle", badge: true }));
  assert.ok(!raised(), "the badge ends: the star comes back down");
});

test("a badge whose status the text beside it already says is hidden from assistive tech", async () => {
  await env.mount(face({ size: 36, state: "working", badge: true, badgeSilent: true }));
  assert.equal(badge()?.getAttribute("aria-hidden"), "true");
  assert.equal(badge()?.getAttribute("role"), null, "no image role");
  assert.equal(badge()?.getAttribute("aria-label"), null, "and no name to add to the row's");
  assert.equal(badge()?.getAttribute("data-kind"), "working", "it is still drawn");
});

test("a badge pops in when the status changes, not when the list first draws it", async () => {
  await env.mount(face({ size: 36, state: "working", badge: true }));
  assert.ok(badge() && badge()!.getAttribute("data-pop") === null, "the first render does not pop");
  await env.render(face({ size: 36, state: "waiting", badge: true }));
  assert.equal(badge()?.getAttribute("data-kind"), "waiting");
  assert.notEqual(badge()?.getAttribute("data-pop"), null, "a new kind pops");
  assert.equal(document.querySelectorAll(".kin-face-badge").length, 1, "the old chip is replaced, not stacked");
});

test("a badge shrinks away when the status ends, then leaves the page", async () => {
  await env.mount(face({ size: 36, state: "failed", badge: true }));
  await env.render(face({ size: 36, state: "idle", badge: true }));
  assert.notEqual(badge()?.getAttribute("data-leaving"), null, "leaving, still there for its animation");
  assert.equal(badge()?.getAttribute("data-kind"), "failed", "it keeps what it showed while it leaves");
  await wait(200);
  assert.ok(!badge(), "gone after the exit");
  await env.render(face({ size: 36, state: "waiting", badge: true }));
  assert.equal(badge()?.getAttribute("data-kind"), "waiting", "and it can come back");
  assert.equal(badge()?.getAttribute("data-leaving"), null);
});

test("reduced motion: the badge still shows, ends at once and never pops", async () => {
  reduced = true;
  await env.mount(face({ size: 36, state: "working", badge: true }));
  await env.render(face({ size: 36, state: "waiting", badge: true }));
  assert.equal(badge()?.getAttribute("data-kind"), "waiting", "the status is still said");
  await env.render(face({ size: 36, state: "idle", badge: true }));
  assert.ok(!badge(), "no exit animation to wait for");
});

test("faceStatusOf folds the words lists use into what a face can show", () => {
  assert.equal(mod.faceStatusOf("running"), "working");
  assert.equal(mod.faceStatusOf("approval"), "waiting");
  assert.equal(mod.faceStatusOf("failed"), "failed");
  assert.equal(mod.faceStatusOf("unread"), "idle");
  assert.equal(mod.faceStatusOf(undefined), "idle");
});

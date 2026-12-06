// fork: the parts of the motion foundation that live in components: the sidebar's motion hook, Pill's loading state and
// the Modal's enter and exit. The stylesheet itself is read as text in fork-motion.test.mts.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

type Motion = { className?: string; style: Record<string, string>; onAnimationEnd: (event: unknown) => void };
const env = await forkEnv<{
  useSidebarMotion: (compact: boolean, enabled: boolean, width: number) => Motion;
  Pill: unknown;
}>(
  "motion",
  (path) => `export { useSidebarMotion } from ${path("lib/fork/sidebarMotion.ts")};
             export { Pill } from ${path("components/ui.tsx")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(() => env.unmount());

function Rail({ compact, enabled = true }: { compact: boolean; enabled?: boolean }) {
  const motion = mod.useSidebarMotion(compact, enabled, 300);
  return (h as (...args: unknown[]) => unknown)(
    "aside",
    { id: "rail", className: motion.className, style: motion.style, onAnimationEnd: motion.onAnimationEnd },
    (h as (...args: unknown[]) => unknown)("span", { id: "face" }),
  );
}
const rail = () => document.getElementById("rail")!;
const animationEnd = (target: Element) =>
  env.mod.act(async () => {
    target.dispatchEvent(new env.window.Event("animationend", { bubbles: true }));
  });

test("the rail has no motion on its first render, then expands or collapses with the toggle", async () => {
  await env.mount(h(Rail, { compact: true }));
  assert.ok(!rail().className, "no motion on mount");
  assert.equal(rail().style.getPropertyValue("--kin-sidebar-w"), "300px");
  await env.render(h(Rail, { compact: false }));
  assert.equal(rail().className, "kin-sidebar-expanding");
  await env.render(h(Rail, { compact: true }));
  assert.equal(rail().className, "kin-sidebar-collapsing");
});

test("only the rail's own animation end clears the motion, not a face's", async () => {
  await env.mount(h(Rail, { compact: true }));
  await env.render(h(Rail, { compact: false }));
  await animationEnd(document.getElementById("face")!);
  assert.equal(rail().className, "kin-sidebar-expanding", "a bubbling animation does not end the rail's");
  await animationEnd(rail());
  assert.ok(!rail().className, "the rail's end clears it, so nothing stays clipped");
  await env.render(h(Rail, { compact: true }));
  assert.equal(rail().className, "kin-sidebar-collapsing", "and the next toggle starts again");
});

test("a sidebar that is a full-screen list has no rail motion", async () => {
  await env.mount(h(Rail, { compact: true, enabled: false }));
  await env.render(h(Rail, { compact: false, enabled: false }));
  assert.ok(!rail().className);
});

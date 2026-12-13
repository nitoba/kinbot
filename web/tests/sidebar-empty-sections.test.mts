// A section with no bot has no heading in the sidebar (issue #294's follow-up): on a desktop, on a phone and on the rail,
// unless "Show everything in the sidebar" is on, and while a bot is dragged the empty section is still there to drop it in.
// The real Sidebar and the real store. Never `assert.equal` on a DOM node: a failing one prints the whole tree.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

type Store = { getState: () => Record<string, any>; setState: (patch: object) => void };
const env = await moduleEnv<{ Sidebar: unknown; useApp: Store; useSidebarGrowth: Store }>(
  "sidebar-empty-sections",
  (path) => `export { Sidebar } from ${path("components/Sidebar.tsx")};
             export { useApp } from ${path("store.ts")};
             export { useSidebarGrowth } from ${path("lib/kinbot/sidebarGrowth.ts")};`,
);
const { h, mod, window } = env;
Object.defineProperty(globalThis, "DOMRect", { configurable: true, value: window.DOMRect });
after(() => env.close());

const bot = (slug: string, name: string, extra: Record<string, unknown> = {}) => ({
  slug,
  name,
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  shape: "ball",
  color: "green",
  section: null,
  pinned: false,
  ...extra,
});

beforeEach(() => {
  globalThis.fetch = (async () => Response.json({})) as typeof fetch;
  mod.useSidebarGrowth.setState({ showAll: false });
  mod.useApp.setState({
    bots: { atlas: bot("atlas", "Atlas", { section: "Chores" }), scout: bot("scout", "Scout") },
    threads: {},
    // "Home & life" holds nobody; "Chores" holds Atlas.
    settings: { sections: ["Home & life", "Chores"] },
    selected: null,
    sidebarCompact: false,
    toast: null,
  });
});
afterEach(async () => {
  await env.unmount();
  mod.useApp.setState({ sidebarCompact: false });
});

const pointer = (type: string, init: Record<string, unknown> = {}) =>
  new window.PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "mouse", button: 0, ...init });
const text = () => document.body.textContent ?? "";
const zone = (name: string) => document.querySelector(`[data-drop-section="${name}"]`);

for (const [name, props] of [
  ["a desktop", {}],
  ["a phone", { wide: true }],
] as const) {
  test(`on ${name} the section with no bot has no heading, and the one with a bot keeps it`, async () => {
    await env.mount(h(mod.Sidebar, props));
    assert.ok(text().includes("Chores"), "Chores holds a bot: its heading stays");
    assert.ok(!text().includes("Home & life"), "Home & life holds nobody: no heading");
  });

  test(`on ${name} "Show everything in the sidebar" brings the empty heading back`, async () => {
    mod.useSidebarGrowth.setState({ showAll: true });
    await env.mount(h(mod.Sidebar, props));
    assert.ok(text().includes("Home & life"));
    assert.ok(text().includes("Chores"));
  });

  test(`on ${name} a section that has only a pinned bot is empty too`, async () => {
    mod.useApp.setState({ bots: { atlas: bot("atlas", "Atlas", { section: "Chores", pinned: true }) } });
    await env.mount(h(mod.Sidebar, props));
    assert.ok(!text().includes("Chores"), "the pinned bot shows above the sections; the section has nobody");
  });
}

test("on the rail there is no heading for an empty section, nor for any", async () => {
  mod.useApp.setState({ sidebarCompact: true });
  await env.mount(h(mod.Sidebar));
  assert.ok(!text().includes("Home & life"));
  assert.ok(!text().includes("Chores"));
  assert.ok(document.querySelector('.kin-rail-bot[aria-label="Atlas"]'), "the bots are there");
});

test("while a bot is dragged the empty section is there to drop it in, and it goes when the drag ends", async () => {
  await env.mount(h(mod.Sidebar));
  assert.ok(!zone("Home & life"), "no empty section before the drag");
  const row = document.querySelector<HTMLElement>('[data-bot-slug="atlas"] .bot-row')!;
  await env.act(async () => {
    row.dispatchEvent(pointer("pointerdown", { clientX: 20, clientY: 20 }));
  });
  await env.act(async () => {
    window.dispatchEvent(pointer("pointermove", { clientX: 60, clientY: 120 }));
    await env.flush();
  });
  assert.ok(zone("Home & life"), "the empty section is a place to drop while a bot is on its way");
  assert.ok(text().includes("Home & life"));
  await env.act(async () => {
    window.dispatchEvent(pointer("pointerup", { clientX: 60, clientY: 120 }));
    await env.flush();
  });
  assert.ok(!zone("Home & life"), "the drag is over and nobody went there: no heading again");
});

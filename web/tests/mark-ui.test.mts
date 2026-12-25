// The logo as the sidebar, the rail and the tab show it (components/kinbot/KinbotMark.tsx, SidebarBrand.tsx,
// lib/kinbot/useMarkState.ts), driven through the real components in happy-dom.
// Never `assert.equal`/`deepEqual` on a DOM node, and never `assert.equal(el, null)`: a failing one prints the whole tree.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

type Store = { getState: () => Record<string, unknown>; setState: (patch: object) => void };
const env = await moduleEnv<{
  KinbotMark: unknown;
  SidebarBrand: unknown;
  RailBrand: unknown;
  setFavicon: (doc: Document, href: string) => boolean;
  useFavicon: (picture: string | null) => void;
  useApp: Store;
}>(
  "mark-ui",
  (path) => `export { KinbotMark } from ${path("components/kinbot/KinbotMark.tsx")};
             export { SidebarBrand, RailBrand } from ${path("components/kinbot/SidebarBrand.tsx")};
             export { setFavicon, useFavicon } from ${path("lib/kinbot/useMarkState.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(async () => {
  await env.unmount();
  mod.useApp.setState({ connection: "closed", offline: false, auth: "unknown", bots: {}, threads: {}, selected: null });
  document.head.replaceChildren();
});

const mark = () => document.querySelector<SVGElement>("svg.kin-logo");
const lamps = () => [...document.querySelectorAll<SVGElement>(".kin-logo-lamp")];
const litLamps = () =>
  lamps()
    .filter((lamp) => lamp.style.opacity === "1")
    .map((lamp) => lamp.dataset.lamp);

test("the mark draws the character and reads as decoration unless it is named", async () => {
  await env.mount(h(mod.KinbotMark, { size: 64 }));
  const svg = mark();
  assert.ok(svg, "an inline SVG");
  assert.ok(svg.getAttribute("aria-hidden") === "true");
  assert.ok(!svg.getAttribute("role"));
  assert.ok(svg.querySelector(".kin-logo-antenna"), "the antenna");
  assert.ok(svg.querySelector(".kin-logo-bulb"), "the bulb");
  assert.ok(svg.querySelectorAll(".kin-logo-eye").length === 2, "two eyes");
  assert.ok(svg.getAttribute("width") === "64" && svg.getAttribute("height") === "64");
  await env.render(h(mod.KinbotMark, { size: 64, title: "Kinbot · Kinbot's engine disconnected" }));
  assert.ok(mark()!.getAttribute("role") === "img");
  assert.ok(mark()!.getAttribute("aria-label") === "Kinbot · Kinbot's engine disconnected");
  assert.ok(!mark()!.getAttribute("aria-hidden"));
});

test("a mark from 24 px up has its volume: filters, shine and cheeks", async () => {
  await env.mount(h(mod.KinbotMark, { size: 24 }));
  const svg = mark()!;
  assert.ok(svg.querySelectorAll("filter").length === 2, "the inner shade and the inner light");
  assert.ok(svg.querySelectorAll("[filter]").length === 2);
  assert.ok(svg.querySelector(".kin-logo-glint"), "the bulb's shine");
  assert.ok(svg.querySelector(".kin-logo-eye-glint"), "the eyes' shine");
  assert.ok(svg.querySelectorAll(".kin-logo-cheek").length === 2, "the cheeks");
  assert.ok(!svg.hasAttribute("data-flat"));
});

test("below 24 px the mark is flat: no filters, shine or cheeks", async () => {
  await env.mount(h(mod.KinbotMark, { size: 16 }));
  const svg = mark()!;
  assert.ok(svg.querySelectorAll("filter").length === 0, "no filters");
  assert.ok(svg.querySelectorAll("[filter]").length === 0);
  assert.ok(!svg.querySelector(".kin-logo-glint"));
  assert.ok(!svg.querySelector(".kin-logo-eye-glint"));
  assert.ok(!svg.querySelector(".kin-logo-cheek"));
  assert.ok(svg.hasAttribute("data-flat"));
  assert.ok(
    svg.querySelector(".kin-logo-bulb") && svg.querySelectorAll(".kin-logo-eye").length === 2,
    "still a character",
  );
});

test("each state lights its own bulb, and only that one", async () => {
  const expected = { ok: ["ok"], working: ["ok"], reconnecting: ["amber"], down: ["red"] } as const;
  await env.mount(h(mod.KinbotMark, { size: 40, state: "ok" }));
  for (const [state, lit] of Object.entries(expected)) {
    await env.render(h(mod.KinbotMark, { size: 40, state }));
    assert.ok(mark()!.getAttribute("data-state") === state, `${state}: the state is on the mark`);
    assert.deepEqual(litLamps(), lit, `${state}: the lit bulb`);
  }
  assert.ok(lamps().length === 3, "the three bulbs stay in the tree, so the colour can cross-fade");
});

test("two marks on a page never share a gradient or a filter id", async () => {
  await env.mount(h("div", null, h(mod.KinbotMark, { size: 28 }), h(mod.KinbotMark, { size: 34 })));
  const ids = [...document.querySelectorAll("svg.kin-logo [id]")].map((el) => el.id);
  assert.ok(ids.length > 8);
  assert.ok(new Set(ids).size === ids.length, "every id is unique across both marks");
  for (const svg of document.querySelectorAll("svg.kin-logo")) {
    for (const el of svg.querySelectorAll("[fill^='url(#'], [filter^='url(#']")) {
      const ref = (el.getAttribute("fill") ?? el.getAttribute("filter"))!.slice(5, -1);
      assert.ok(svg.querySelector(`[id="${ref}"]`), `${ref} is defined in its own svg`);
    }
  }
});

async function seed(state: Record<string, unknown>) {
  await env.act(async () => {
    mod.useApp.setState(state);
  });
}

test("the brand row wears the mark in the sidebar's state, with the status said only when it is not fine", async () => {
  await seed({ connection: "open", offline: false });
  await env.mount(h(mod.SidebarBrand, null, h("button", { "aria-label": "Collapse sidebar" })));
  assert.ok(mark(), "the mark is in the brand row");
  assert.ok(mark()!.getAttribute("width") === "40", "the mark is 40 px, as on the design board");
  assert.ok(!document.querySelector(".kin-logo-ball, .kin-brand-ball"), "the old ball is gone");
  assert.ok(mark()!.getAttribute("data-state") === "ok");
  assert.ok(!document.querySelector(".kin-brand .sr-only"), "connected and idle: nothing extra to hear");
  await seed({ connection: "closed", offline: true });
  assert.ok(mark()!.getAttribute("data-state") === "down");
  assert.ok(document.querySelector(".kin-brand .sr-only")!.textContent!.includes("Kinbot's engine disconnected"));
  await seed({ connection: "connecting", offline: true });
  assert.ok(mark()!.getAttribute("data-state") === "reconnecting");
});

test("the brand row lights the bulb with a bot's work", async () => {
  await seed({
    connection: "open",
    offline: false,
    bots: { a: { slug: "a", projectId: "p-a", mainThreadId: "a-main" } },
    threads: { "a-main": { id: "a-main", projectId: "p-a", status: "running", activityRunStatus: "running" } },
  });
  await env.mount(h(mod.SidebarBrand, null, h("span")));
  assert.ok(mark()!.getAttribute("data-state") === "working");
  await seed({ threads: { "a-main": { id: "a-main", projectId: "p-a", status: "completed" } } });
  assert.ok(mark()!.getAttribute("data-state") === "ok");
});

test("the rail's mark is the Expand button, 34 px, and names the status for assistive tech", async () => {
  await seed({ connection: "open", offline: false });
  let expanded = 0;
  await env.mount(h(mod.RailBrand, { onExpand: () => (expanded += 1) }));
  const button = document.querySelector<HTMLButtonElement>('button[aria-label="Expand sidebar"]')!;
  assert.ok(button.querySelector(".kin-brand-face svg.kin-logo"), "the mark is the face");
  assert.ok(button.querySelector("svg.kin-logo")!.getAttribute("width") === "34");
  assert.ok(button.querySelector(".kin-brand-expand svg"), "the Expand icon it turns into on hover");
  assert.ok(button.getAttribute("aria-description") === "Kinbot · Kinbot's engine connected");
  await seed({ connection: "closed", offline: true });
  assert.ok(button.getAttribute("aria-description") === "Kinbot · Kinbot's engine disconnected");
  await env.click(button);
  assert.ok(expanded === 1);
});

// ---- the tab's icon ----

function Probe({ picture = null }: { picture?: string | null }) {
  mod.useFavicon(picture);
  return null;
}

function link(href = "/favicon-32.png") {
  const el = document.createElement("link");
  el.setAttribute("rel", "icon");
  el.setAttribute("href", href);
  document.head.append(el);
  return el;
}

test("setFavicon changes the icon only when the href is another one", () => {
  const icon = link();
  let writes = 0;
  const set = icon.setAttribute.bind(icon);
  icon.setAttribute = (name: string, value: string) => {
    writes += 1;
    set(name, value);
  };
  assert.ok(mod.setFavicon(document, "/favicon-32-down.png") === true);
  assert.ok(icon.getAttribute("href") === "/favicon-32-down.png");
  assert.ok(mod.setFavicon(document, "/favicon-32-down.png") === false, "the same href is left alone");
  assert.ok(writes === 1, "one write for two calls");
  document.head.replaceChildren();
  assert.ok(mod.setFavicon(document, "/favicon-32.png") === false, "no icon link, nothing to do");
});

test("the tab's icon follows the state, and a bot's own picture still wins", async () => {
  const icon = link();
  await seed({ auth: "ready", connection: "open", offline: false });
  await env.mount(h(Probe, { picture: null }));
  assert.ok(icon.getAttribute("href") === "/favicon-32.png");
  await seed({ connection: "closed", offline: true });
  assert.ok(icon.getAttribute("href") === "/favicon-32-down.png");
  await seed({ connection: "connecting" });
  assert.ok(icon.getAttribute("href") === "/favicon-32-reconnecting.png");
  await seed({
    connection: "open",
    offline: false,
    bots: { a: { projectId: "p", mainThreadId: "m" } },
    threads: { m: { id: "m", projectId: "p", status: "running", activityRunStatus: "running" } },
  });
  assert.ok(icon.getAttribute("href") === "/favicon-32-working.png");
  await env.render(h(Probe, { picture: "/pics/atlas.png" }));
  assert.ok(icon.getAttribute("href") === "/pics/atlas.png", "the bot's picture");
  await env.render(h(Probe, { picture: null }));
  assert.ok(icon.getAttribute("href") === "/favicon-32-working.png", "and back to the state's icon");
});

test("before the sign-in the tab shows the plain icon: there is no link to report on", async () => {
  const icon = link("/favicon-32-down.png");
  await seed({ auth: "password", connection: "closed", offline: false });
  await env.mount(h(Probe, {}));
  assert.ok(icon.getAttribute("href") === "/favicon-32.png");
});

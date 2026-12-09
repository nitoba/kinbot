// fork (#89): dragging a bot between the sidebar's sections, with the keyboard's way to the same. The real BOTS list and the
// real store; the gateway's answer to the save is the test's. A bot dragged ends up where "Move to" would put it (the same save),
// a press that doesn't move is still a click, Esc and a release over nothing change nothing, and a finger isn't a drag.
// Never `assert.equal` on a DOM node: a failing one prints the whole tree.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

type Store = { getState: () => Record<string, any>; setState: (patch: object) => void };
const env = await forkEnv<{ BotsSection: unknown; useApp: Store & ((select: (state: any) => unknown) => any) }>(
  "sidebar-drag",
  (path) => `export { BotsSection } from ${path("components/fork/SidebarBots.tsx")};
             export { useApp } from ${path("store.ts")};`,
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
const SECTIONS = ["Work", "Home"];
type Call = { path: string; body: any };
let calls: Call[] = [];
let failSave = false;
/** What the gateway holds: a save changes it, and the list the app reads back after a save comes from it. */
let served: Record<string, any> = {};
/** Where the pointer is, as far as the page can tell: the test says which element is under it. */
let under: Element | null = null;

beforeEach(() => {
  calls = [];
  failSave = false;
  under = null;
  (document as any).elementFromPoint = () => under;
  globalThis.fetch = (async (path: string, init: RequestInit = {}) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ path, body });
    const slug = /^\/api\/bots\/([^/]+)$/.exec(path)?.[1];
    if (slug && init.method === "PUT") {
      if (failSave) return Response.json({ error: "Couldn't save" }, { status: 500 });
      served[slug] = { ...served[slug], ...body };
      return Response.json(served[slug]);
    }
    if (path === "/api/bots") return Response.json({ bots: Object.values(served) });
    return Response.json({});
  }) as typeof fetch;
  served = {
    atlas: bot("atlas", "Atlas", { section: "Work" }),
    beta: bot("beta", "Beta", { section: "Home" }),
    scout: bot("scout", "Scout"),
    pin: bot("pin", "Pinned One", { pinned: true }),
  };
  mod.useApp.setState({
    bots: { ...served },
    threads: {},
    settings: { sections: SECTIONS },
    selected: null,
    toast: null,
  });
});
afterEach(async () => {
  await env.unmount();
});

/** The sidebar's own grouping, from the store, so a save moves the row. */
function Sidebar({ sections = SECTIONS }: { sections?: string[] }) {
  const bots = Object.values(mod.useApp((state) => state.bots) as Record<string, any>);
  const pinned = bots.filter((candidate) => candidate.pinned);
  const rest = bots.filter((candidate) => !candidate.pinned);
  const groups = sections.map((name) => ({ name, bots: rest.filter((candidate) => candidate.section === name) }));
  const unassigned = rest.filter((candidate) => !candidate.section || !sections.includes(candidate.section));
  if (unassigned.length) groups.push({ name: groups.length ? "Unassigned" : "", bots: unassigned });
  return h(mod.BotsSection, { pinned, groups, selected: null, onMenu() {}, onSectionMenu() {} });
}
const show = (sections?: string[]) => env.mount(h(Sidebar, { sections }));
const rowOf = (slug: string) => document.querySelector<HTMLElement>(`[data-bot-slug="${slug}"]`)!;
const zoneOf = (name: string) => document.querySelector<HTMLElement>(`[data-drop-section="${name}"]`)!;
const buttonOf = (slug: string) => rowOf(slug).querySelector<HTMLButtonElement>(".bot-row")!;
const sectionOfRow = (slug: string) =>
  rowOf(slug)?.closest<HTMLElement>("[data-drop-section]")?.dataset.dropSection ?? null;
const saves = () => calls.filter((call) => call.body !== undefined);
const ghost = () => document.querySelector("[data-drag-ghost]");

const pointer = (type: string, init: Record<string, unknown> = {}) =>
  new window.PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "mouse", button: 0, ...init });
const press = (slug: string, x = 20, y = 20, init: Record<string, unknown> = {}) =>
  env.act(async () => {
    buttonOf(slug).dispatchEvent(pointer("pointerdown", { clientX: x, clientY: y, ...init }));
  });
const moveTo = (x: number, y: number, over: Element | null) =>
  env.act(async () => {
    under = over;
    window.dispatchEvent(pointer("pointermove", { clientX: x, clientY: y }));
    await env.flush();
  });
const release = (x: number, y: number) =>
  env.act(async () => {
    window.dispatchEvent(pointer("pointerup", { clientX: x, clientY: y }));
    await env.flush();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
const key = (slug: string, name: string, extra: Record<string, unknown> = {}) =>
  env.act(async () => {
    buttonOf(slug).dispatchEvent(
      new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...extra }),
    );
    await env.flush();
  });
const status = () => document.querySelector('[role="status"]')!.textContent;
const settle = () => env.act(async () => new Promise((resolve) => setTimeout(resolve, 30)));

test("dragging a bot onto another section moves it there: the ghost follows, the section lights up, the save is Move to's", async () => {
  await show();
  assert.equal(sectionOfRow("atlas"), "Work");
  await press("atlas");
  assert.ok(!ghost(), "a press alone is not a drag");
  await moveTo(22, 21, null);
  assert.ok(!ghost(), "a pixel or two isn't one either");
  await moveTo(60, 120, zoneOf("Home"));
  assert.ok(ghost(), "past the threshold the ghost is there");
  assert.match(ghost()!.textContent!, /Atlas/);
  assert.equal(rowOf("atlas").dataset.dragging, "true", "the row stays where it was, quieter");
  assert.equal(zoneOf("Home").dataset.drop, "over", "the section under the pointer lights up");
  assert.ok(zoneOf("Work").dataset.drop === undefined, "its own section doesn't");
  assert.ok(
    document.documentElement.dataset.kinDrag !== undefined,
    "the page says it is dragging (cursor, no selection)",
  );
  await release(60, 120);
  await settle();
  assert.deepEqual(
    saves().map((call) => [call.path, call.body]),
    [["/api/bots/atlas", { section: "Home", pinned: false }]],
  );
  assert.equal(sectionOfRow("atlas"), "Home", "and the row is in its new section");
  assert.ok(!ghost(), "the ghost is gone");
  assert.ok(document.documentElement.dataset.kinDrag === undefined);
  assert.match(document.querySelector('[role="status"]')!.textContent!, /^Atlas moved to Home\.$/);
});

test("a pinned bot dropped on a section is unpinned into it, and Unassigned clears the section", async () => {
  await show();
  await press("pin");
  await moveTo(50, 100, zoneOf("Work"));
  await release(50, 100);
  assert.deepEqual(saves().at(-1)!.body, { section: "Work", pinned: false });
  await press("beta");
  await moveTo(50, 100, zoneOf("Unassigned"));
  await release(50, 100);
  assert.deepEqual(saves().at(-1)!.body, { section: null, pinned: false });
});

test("a release over nothing, over its own section, or after Esc changes nothing", async () => {
  await show();
  await press("atlas");
  await moveTo(60, 120, null);
  await release(60, 120);
  await press("atlas");
  await moveTo(60, 120, zoneOf("Work"));
  assert.ok(zoneOf("Work").dataset.drop === undefined, "its own section is no target");
  await release(60, 120);
  await press("atlas");
  await moveTo(60, 120, zoneOf("Home"));
  assert.equal(zoneOf("Home").dataset.drop, "over");
  await env.act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await env.flush();
  });
  assert.ok(!ghost(), "Esc puts it down");
  assert.ok(zoneOf("Home").dataset.drop === undefined);
  await release(60, 120);
  assert.deepEqual(saves(), [], "nothing was saved, three times");
  assert.equal(sectionOfRow("atlas"), "Work");
});

test("a press that doesn't move is still a click, and the click after a drop is not a choice of that bot", async () => {
  await show();
  await press("atlas");
  await release(20, 20);
  await env.click(buttonOf("atlas"));
  assert.equal(mod.useApp.getState().selected, "atlas", "a click selects");
  mod.useApp.setState({ selected: null });
  await press("atlas");
  await moveTo(60, 120, zoneOf("Work"));
  // The mouse comes up over the row it started from: the browser clicks it right after, and the drag swallows that click.
  await env.act(async () => {
    window.dispatchEvent(pointer("pointerup", { clientX: 60, clientY: 120 }));
    buttonOf("atlas").click();
    await env.flush();
  });
  assert.ok(mod.useApp.getState().selected === null, "dropping it back is not opening it");
  await new Promise((resolve) => setTimeout(resolve, 20));
  await env.click(buttonOf("atlas"));
  assert.equal(mod.useApp.getState().selected, "atlas", "and the next click is a click again");
});

test("a finger doesn't drag (it scrolls, and a long press opens Move to), and the Options button isn't a handle", async () => {
  await show();
  await press("atlas", 20, 20, { pointerType: "touch" });
  await moveTo(60, 120, zoneOf("Home"));
  assert.ok(!ghost());
  await release(60, 120);
  await env.act(async () => {
    rowOf("atlas")
      .querySelector<HTMLButtonElement>("[data-no-drag]")!
      .dispatchEvent(pointer("pointerdown", { clientX: 20, clientY: 20 }));
  });
  await moveTo(60, 120, zoneOf("Home"));
  assert.ok(!ghost());
  await release(60, 120);
  assert.deepEqual(saves(), []);
});

test("a failed save says so and leaves the bot where it was", async () => {
  failSave = true;
  await show();
  await press("atlas");
  await moveTo(60, 120, zoneOf("Home"));
  await release(60, 120);
  await settle();
  assert.match(String(mod.useApp.getState().toast ?? ""), /Couldn't save/);
  assert.equal(sectionOfRow("atlas"), "Work");
});

test("while a bot is dragged and nobody is unassigned there is still a place to put it back", async () => {
  served = { atlas: bot("atlas", "Atlas", { section: "Work" }), beta: bot("beta", "Beta", { section: "Home" }) };
  mod.useApp.setState({ bots: { ...served } });
  await show();
  assert.ok(!zoneOf("Unassigned"), "no zone at rest");
  await press("atlas");
  await moveTo(60, 120, null);
  assert.ok(zoneOf("Unassigned"), "a drop zone appears while dragging");
  await moveTo(60, 140, zoneOf("Unassigned"));
  await release(60, 140);
  assert.deepEqual(saves().at(-1)!.body, { section: null, pinned: false });
});

test("Alt+ArrowDown sends the focused bot to the next section, Alt+ArrowUp to the previous one, and says so", async () => {
  await show();
  assert.equal(buttonOf("atlas").getAttribute("aria-keyshortcuts"), "Alt+ArrowUp Alt+ArrowDown");
  assert.match(buttonOf("atlas").getAttribute("aria-description")!, /Alt plus the up or down arrow/);
  buttonOf("atlas").focus();
  await key("atlas", "ArrowDown", { altKey: true });
  await settle();
  assert.deepEqual(saves().at(-1)!.body, { section: "Home", pinned: false });
  assert.equal(sectionOfRow("atlas"), "Home");
  assert.equal(status(), "Atlas moved to Home.");
  assert.ok(document.activeElement === buttonOf("atlas"), "the focus stays on the bot, in its new section");
  await key("atlas", "ArrowDown", { altKey: true });
  await settle();
  assert.deepEqual(saves().at(-1)!.body, { section: null, pinned: false }, "the last stop is Unassigned");
  await key("atlas", "ArrowDown", { altKey: true });
  await settle();
  assert.equal(status(), "Atlas is already in the last section.");
  assert.equal(saves().length, 2, "and nothing more was saved");
  await key("atlas", "ArrowUp", { altKey: true });
  await settle();
  assert.deepEqual(saves().at(-1)!.body, { section: "Home", pinned: false });
  // Without Alt the arrows are the page's own.
  const before = saves().length;
  await key("atlas", "ArrowDown");
  assert.equal(saves().length, before);
});

test("with no section there is nothing to drag between and the row promises no keys", async () => {
  mod.useApp.setState({
    bots: { atlas: bot("atlas", "Atlas"), beta: bot("beta", "Beta") },
    settings: { sections: [] },
  });
  await show([]);
  assert.ok(buttonOf("atlas").getAttribute("aria-keyshortcuts") === null);
  await press("atlas");
  await moveTo(60, 120, null);
  assert.ok(!ghost());
  await key("atlas", "ArrowDown", { altKey: true });
  assert.deepEqual(saves(), []);
});

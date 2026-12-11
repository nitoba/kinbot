// The Bot map as an org chart (delivery 7), driven the way a person does: the page mounted for real in happy-dom,
// the gateway answered by the test. Leads on top, sections, the "No section" strip, lines and counts from real exchanges,
// the range switch, the side panel, Edit sections, dragging a bot into a section, the phone and the states.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

// React act's browser fallback creates Node message ports in this bundled test; close them after the suite.
const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://bot-map-ui.test", width: 1440, height: 900 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLSelectElement",
  "FormData",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "PointerEvent",
  "KeyboardEvent",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "ResizeObserver",
  "IntersectionObserver",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
  return (this.hidden ? [] : [{ width: 32, height: 32 }]) as unknown as DOMRectList;
};

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "bot-map-entry",
      resolveId: (id) => (id.endsWith("virtual:bot-map") ? "\0bot-map" : undefined),
      load: (id) =>
        id === "\0bot-map"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { BotMapPage } from ${JSON.stringify(`${src}components/kinbot/BotMapPage.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:bot-map", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "bot-map-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const { createElement: h, act, createRoot, BotMapPage, useApp, t3 } = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = new Date().setHours(12, 0, 0, 0);
const ago = (ms: number) => new Date(now - ms).toISOString();

const botOf = (slug: string, name: string, color: string, over: Record<string, unknown> = {}) => ({
  slug,
  name,
  label: "",
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  color,
  shape: "ball",
  workspaceRoot: `/bots/${slug}`,
  section: null,
  primary: false,
  pinned: false,
  hidden: false,
  createdAt: "2026-01-01T00:00:00Z",
  ...over,
});
const HOME = "Home & life";
const roster = () => ({
  atlas: botOf("atlas", "Atlas", "green", { primary: true, label: "Personal assistant" }),
  financas: botOf("financas", "Finanças", "orange", { section: HOME, label: "Money" }),
  saude: botOf("saude", "Saúde", "pink", { section: HOME, label: "Health" }),
  casa: botOf("casa", "Casa", "teal", { section: HOME, label: "Home · devices" }),
  dev: botOf("dev", "Dev", "blue", { section: "Work", label: "Code" }),
  pesquisa: botOf("pesquisa", "Pesquisa", "purple", { section: "Work", label: "Research" }),
  test: botOf("test", "Test bot", "gray"),
});

type Gateway = {
  messages: unknown[];
  rooms: unknown[];
  views: Record<string, unknown>;
  calls: { method: string; path: string; body: any }[];
  failTalk: boolean;
  unread: string[];
};
let gateway: Gateway;
const messageFor = (id: string, from: string, to: string, at: string, threadId = `${from}-main`) => ({
  id,
  from,
  to,
  at,
  threadId,
});
const json = (value: unknown) => Response.json(value);
/** What the app's own calls come back with: the gateway's lists, and a save that changes what the next list says. */
const answer = async (input: string, init: RequestInit = {}) => {
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  gateway.calls.push({ method, path: input, body });
  if (input === "/api/bot-talk")
    return gateway.failTalk
      ? new Response("{}", { status: 500 })
      : json({ messages: gateway.messages, unread: gateway.unread });
  if (input === "/api/rooms") return json({ rooms: gateway.rooms });
  const room = /^\/api\/rooms\/([^/]+)$/.exec(input);
  if (room) return json({ room: gateway.views[room[1]] });
  const save = /^\/api\/bots\/([^/]+)$/.exec(input);
  if (save && method === "PUT") {
    const state = useApp.getState();
    useApp.setState({ bots: { ...state.bots, [save[1]]: { ...state.bots[save[1]], ...body } } });
    return json({ ...state.bots[save[1]], ...body });
  }
  if (input === "/api/bots") return json({ bots: Object.values(useApp.getState().bots) });
  if (input === "/api/settings" && method === "PUT") return json({ ...useApp.getState().settings, ...body });
  return json({});
};

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
let selected: unknown[];
beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now });
  selected = [];
  gateway = { messages: [], rooms: [], views: {}, calls: [], failTalk: false, unread: [] };
  t3.call = async () => ({});
  t3.dispatch = async (command) => {
    selected.push(command);
    return { sequence: 1 };
  };
  globalThis.fetch = answer;
  useApp.setState({
    bots: roster(),
    projects: {},
    threads: {},
    threadData: {},
    providers: [],
    settings: { sections: [HOME, "Work"], beta: {} },
    selected: null,
    selectedThreadId: null,
    page: "map",
    dialog: null,
    toast: null,
  });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  mock.timers.reset();
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const render = async (props: Record<string, unknown> = {}) => {
  await act(async () => {
    root.render(h(BotMapPage, { narrow: false, onBack: () => {}, ...props }));
    await flush();
  });
  // The sources answer on the next turns of the loop.
  await act(async () => {
    await flush();
    await flush();
  });
};
const click = async (el: Element | null | undefined) => {
  assert.ok(el, "the control exists");
  await act(async () => {
    (el as HTMLElement).click();
    await flush();
  });
};
const fire = async (el: Element | null | undefined, type: string, init: Record<string, unknown> = {}) => {
  assert.ok(el, "the target exists");
  await act(async () => {
    el.dispatchEvent(new window.Event(type, { bubbles: true, cancelable: true, ...init }));
    await flush();
  });
};
const buttonsOf = (scope: ParentNode) => [...scope.querySelectorAll("button")];
const byText = (text: string, scope: ParentNode = host) =>
  buttonsOf(scope).find((el) => el.textContent?.trim() === text);
const node = (slug: string) => host.querySelector<HTMLElement>(`button[data-bot="${slug}"]`);
const team = (name: string) => host.querySelector<HTMLElement>(`section[data-team="${name}"]`);
const lines = () =>
  [...host.querySelectorAll<SVGElement>("path[data-line]")].map(
    (line) => [line.dataset.line, line.dataset.kind] as const,
  );
const lineOf = (a: string, b: string) =>
  host.querySelector<SVGElement>(`path[data-line="${[a, b].toSorted().join("|")}"]`);
const chips = () =>
  Object.fromEntries(
    [...host.querySelectorAll<HTMLElement>("[data-chip]")].map((chip) => [chip.dataset.chip, chip.textContent]),
  );
const panel = () => host.querySelector<HTMLElement>("aside");
/** "Dev | Container lists · 2h ago | 3": who, what about and when, how many. */
const panelRows = () =>
  [...(panel()?.querySelectorAll<HTMLElement>("[data-other]") ?? [])].map((row) =>
    [...row.querySelectorAll("[data-part]")].map((el) => el.textContent).join(" | "),
  );
const putsTo = (path: string) =>
  gateway.calls.filter((call) => call.method === "PUT" && call.path === path).map((call) => call.body);

/** The design's week: Atlas works a lot with Dev, a bit with Pesquisa and Casa, Dev and Pesquisa talked once. */
const week = () => {
  useApp.setState({
    threads: {
      "task-1": { id: "task-1", title: "Container lists" },
      "task-2": { id: "task-2", title: "Weekly brief" },
    },
  });
  gateway.messages = [
    messageFor("m1", "atlas", "dev", ago(2 * HOUR), "task-1"),
    messageFor("m2", "dev", "atlas", ago(3 * HOUR), "task-1"),
    messageFor("m3", "atlas", "dev", ago(5 * HOUR), "task-1"),
    messageFor("m4", "dev", "pesquisa", ago(HOUR), "dev-main"),
    messageFor("m5", "atlas", "casa", ago(3 * DAY)),
    messageFor("m6", "pesquisa", "atlas", ago(20 * DAY), "task-2"),
  ];
};

test("with no sections the crew stands around the main bot, and Edit sections brings the chart back", async () => {
  useApp.setState({ settings: { ...useApp.getState().settings, sections: [] } });
  const bots = roster();
  for (const bot of Object.values(bots)) bot.section = undefined;
  useApp.setState({ bots });
  week();
  await render();
  assert.equal(host.querySelector("[data-layout]")!.getAttribute("data-layout"), "orbit");
  assert.equal(host.querySelectorAll("button[data-bot]").length, Object.keys(bots).length, "everyone is there");
  assert.ok(host.querySelector('[data-center] button[data-bot="atlas"]'), "the main bot in the middle");
  assert.deepEqual(chips(), { "atlas|dev": "⇆ 3", "dev|pesquisa": "⇆ 1" }, "who talked with whom, as in the chart");
  await click(node("dev"));
  assert.match(panel()!.getAttribute("aria-label")!, /^Dev/);
  await click(byText("Edit sections"));
  assert.equal(host.querySelector("[data-layout]")!.getAttribute("data-layout"), "wide");
});

test("the lead is on top, the teams below in their sections, and bots with no team in their own strip", async () => {
  await render();
  const leads = host.querySelector('[data-row="leads"]');
  assert.deepEqual(
    buttonsOf(leads!).map((el) => el.dataset.bot),
    ["atlas"],
  );
  assert.match(leads!.textContent!, /Lead/);
  assert.match(leads!.textContent!, /Personal assistant/);
  assert.deepEqual(
    buttonsOf(team(HOME)!).map((el) => el.dataset.bot),
    ["casa", "financas", "saude"],
  );
  assert.deepEqual(
    buttonsOf(team("Work")!).map((el) => el.dataset.bot),
    ["dev", "pesquisa"],
  );
  const strip = host.querySelector('section[aria-label="No section"]')!;
  assert.deepEqual(
    buttonsOf(strip).map((el) => el.dataset.bot),
    ["test"],
  );
  assert.match(strip.textContent!, /Drag a bot into a section to group it/);
  // Top to bottom: the lead, then the teams, then the strip.
  const order = [leads, team(HOME), strip];
  for (let i = 1; i < order.length; i++)
    assert.ok(order[i - 1]!.compareDocumentPosition(order[i]!) & 4, "document order is the chart's");
  assert.equal(host.querySelector("h1")?.textContent, "Bot map");
  assert.match(host.querySelector("header p")!.textContent!, /^Who works with whom · last 24 h$/);
});

test("a node's face wears the badge of its bot's status, and the panel's does too", async () => {
  await act(async () => {
    useApp.setState({
      threads: {
        "atlas-main": { id: "atlas-main", title: "Atlas", pendingRuntimeRequest: { kind: "command_approval" } },
        "dev-main": { id: "dev-main", title: "Dev", status: "running", activityRunStatus: "running" },
        "casa-main": { id: "casa-main", title: "Casa", status: "failed" },
      },
    });
  });
  await render();
  const face = (slug: string) =>
    host.querySelector(`[data-map-face="${slug}"] .kin-face-badge`)?.getAttribute("data-kind") ?? null;
  assert.equal(face("atlas"), "waiting");
  assert.equal(face("dev"), "working");
  assert.equal(face("casa"), "failed");
  assert.equal(face("pesquisa"), null, "a quiet bot wears none");
  assert.ok(!host.querySelector("[data-map-face] [aria-label='Waiting on you']"), "no plain dot beside it");
  assert.equal(
    host.querySelector("aside .kin-face-badge")?.getAttribute("data-kind"),
    "waiting",
    "the panel opens on the lead, with the same badge",
  );
});

test("with no exchanges every line is a dashed reports-to with no count, and the panel says so", async () => {
  await render();
  const drawn = lines();
  assert.deepEqual(
    drawn.map(([, kind]) => kind),
    Array(5).fill("reports"),
    "the lead to each of the five team bots",
  );
  assert.ok(drawn.every(([id]) => id!.includes("atlas")));
  assert.ok(!drawn.some(([id]) => id!.includes("test")), "a bot with no team has no reports-to line");
  assert.deepEqual(chips(), {});
  assert.match(panel()!.textContent!, /No exchanges in the last 24 h/);
  assert.match(host.textContent!, /Reports to, no talk yet/);
});

test("lines and counts come from the exchanges: weight by amount, a count on each, peers neutral", async () => {
  week();
  await render();
  assert.equal(lineOf("atlas", "dev")?.dataset.kind, "a-lot");
  assert.equal(lineOf("dev", "pesquisa")?.dataset.kind, "talked");
  assert.equal(lineOf("atlas", "dev")?.dataset.lead, "true", "from the lead: its colour");
  assert.equal(lineOf("dev", "pesquisa")?.dataset.lead, undefined, "between two team bots: neutral");
  assert.equal(lineOf("atlas", "casa")?.dataset.kind, "reports", "talked 3 days ago, so not in the last 24 h");
  assert.deepEqual(chips(), { "atlas|dev": "⇆ 3", "dev|pesquisa": "⇆ 1" });
  // The lead's lines use its colour token; nothing carries a colour value of its own.
  assert.ok(
    host.querySelector("path[data-line]")!.closest("svg")!.style.getPropertyValue("--bot-fill"),
    "the chart's lines read the lead's token",
  );
  assert.ok(!/<svg[^>]*\b(stroke|fill)="#/i.test(host.innerHTML), "no colour value of its own on a line");
});

test("a solid line from the lead draws itself in, a peer's or a reports-to line fades in, and a count pops when its number changes", async () => {
  week();
  await render();
  const talked = lineOf("atlas", "dev")!;
  assert.equal(talked.dataset.draw, "true", "a talk line from the lead is drawn along its length");
  assert.equal(talked.getAttribute("pathLength"), "1");
  assert.ok(talked.classList.contains("kin-map-line"));
  const peer = lineOf("dev", "pesquisa")!;
  assert.equal(peer.dataset.draw, undefined, "a dashed line cannot be drawn along its length");
  assert.ok(peer.getAttribute("stroke-dasharray"), "the peer link is dashed");
  assert.ok(lineOf("atlas", "financas")!.getAttribute("stroke-dasharray"), "reports-to is dotted");
  const before = host.querySelector('[data-chip="atlas|dev"]');
  assert.ok(before!.classList.contains("kin-map-chip"));
  await click(byText("7 days", host.querySelector('[role="group"][aria-label="Range"]')!));
  const afterSwitch = host.querySelector('[data-chip="atlas|dev"]');
  assert.ok(afterSwitch!.textContent === "⇆ 3", "the count is the same 3 over 7 days");
  assert.ok(host.querySelector('[data-chip="atlas|casa"]'), "a new pair arrives with its own count");
  assert.ok(before === afterSwitch, "the same number keeps its element: nothing pops without a change");
});

test("the range switch counts again: 7 days brings in Casa, 30 days Pesquisa's older message", async () => {
  week();
  await render();
  const range = host.querySelector('[role="group"][aria-label="Range"]')!;
  assert.deepEqual(
    buttonsOf(range).map((el) => [el.textContent, el.getAttribute("aria-pressed")]),
    [
      ["24 h", "true"],
      ["7 days", "false"],
      ["30 days", "false"],
    ],
  );
  await click(byText("7 days", range));
  assert.equal(lineOf("atlas", "casa")?.dataset.kind, "talked");
  assert.equal(chips()["atlas|casa"], "⇆ 1");
  assert.equal(lineOf("atlas", "pesquisa")?.dataset.kind, "reports");
  assert.match(host.querySelector("header p")!.textContent!, /last 7 days$/);
  await click(byText("30 days", range));
  assert.equal(lineOf("atlas", "pesquisa")?.dataset.kind, "talked");
  assert.match(host.querySelector("header p")!.textContent!, /last 30 days$/);
  assert.match(panel()!.textContent!, /Last 30 days/);
});

test("the panel starts on the lead and follows the bot that is clicked, listing who it worked with", async () => {
  week();
  await render();
  assert.match(panel()!.querySelector("h2")!.textContent!, /^Atlas$/);
  assert.match(panel()!.textContent!, /Personal assistant · Lead/);
  assert.deepEqual(panelRows(), ["Dev | Container lists · 2h ago | 3"]);
  await click(node("dev"));
  assert.equal(node("dev")!.getAttribute("aria-pressed"), "true");
  assert.equal(panel()!.querySelector("h2")!.textContent, "Dev");
  assert.deepEqual(panelRows(), ["Atlas | Container lists · 2h ago | 3", "Pesquisa | Direct message · 1h ago | 1"]);
  // A row in the panel moves the selection to that bot.
  await click(panel()!.querySelector('[data-other="pesquisa"]'));
  assert.equal(panel()!.querySelector("h2")!.textContent, "Pesquisa");
  // "Open Pesquisa" opens its chat.
  await click(panel()!.querySelector('[aria-label="Open Pesquisa"]'));
  assert.equal(useApp.getState().selected, "pesquisa");
  assert.equal(useApp.getState().page, null);
});

/** Lines drawn at the dimmed opacity. */
const faded = () =>
  lines()
    .filter(([id]) => lineOf(...(id!.split("|") as [string, string]))?.getAttribute("opacity") === "0.3")
    .map(([id]) => id);

test("looking at one bot keeps its lines and fades the others", async () => {
  week();
  await render();
  assert.deepEqual(faded(), []);
  await click(node("dev"));
  assert.deepEqual(
    faded().toSorted(),
    ["atlas|casa", "atlas|financas", "atlas|pesquisa", "atlas|saude"],
    "everything that doesn't touch Dev",
  );
  assert.deepEqual(Object.keys(chips()).toSorted(), ["atlas|dev", "dev|pesquisa"]);
});

test("discussions a bot opened and roundtable replies are exchanges too; a panel room and a user's discussion are not", async () => {
  const turn = (id: string, runs: unknown[]) => ({
    id,
    at: ago(HOUR),
    text: "",
    mentions: [],
    replyTo: null,
    status: "done",
    runs,
  });
  gateway.rooms = [
    {
      id: "infra",
      name: "infra",
      mode: "roundtable",
      members: [],
      lastTurnAt: ago(HOUR),
      discussions: [
        {
          id: "d1",
          title: "Server update",
          openedAt: ago(2 * HOUR),
          openedBy: { kind: "bot", slug: "atlas" },
          members: [
            { slug: "atlas", threadId: null },
            { slug: "casa", threadId: null },
          ],
          state: { state: "active" },
        },
        {
          id: "d2",
          title: "Backups",
          openedAt: ago(2 * HOUR),
          openedBy: { kind: "user" },
          members: [
            { slug: "saude", threadId: null },
            { slug: "financas", threadId: null },
          ],
          state: { state: "active" },
        },
      ],
    },
    { id: "panel", name: "panel", mode: "panel", members: [], lastTurnAt: ago(HOUR), discussions: [] },
  ];
  gateway.views = {
    infra: {
      id: "infra",
      name: "infra",
      settings: { mode: "roundtable" },
      turns: [
        turn("t1", [
          { slug: "dev", status: "replied", at: ago(HOUR) },
          { slug: "pesquisa", status: "replied", at: ago(HOUR) },
        ]),
      ],
    },
    panel: {
      id: "panel",
      name: "panel",
      settings: { mode: "panel" },
      turns: [
        turn("t2", [
          { slug: "saude", status: "replied" },
          { slug: "financas", status: "replied" },
        ]),
      ],
    },
  };
  await render();
  assert.deepEqual(chips(), { "atlas|casa": "⇆ 1", "dev|pesquisa": "⇆ 1" });
  await click(node("casa"));
  assert.deepEqual(panelRows(), ["Atlas | Server update · 2h ago | 1"]);
  await click(node("dev"));
  assert.deepEqual(panelRows(), ["Pesquisa | #infra · 1h ago | 1"]);
  assert.ok(!gateway.calls.some((call) => call.path === "/api/rooms/panel"), "a panel room's turns are not even read");
});

test("Edit sections adds, reorders and deletes sections through the settings and bot routes", async () => {
  await render();
  assert.ok(!host.querySelector('[aria-label="Delete Work"]'), "no controls until editing");
  await click(byText("Edit sections"));
  assert.equal(byText("Done")?.getAttribute("aria-pressed"), "true");
  // Add
  const input = host.querySelector<HTMLInputElement>('input[aria-label="New section name"]')!;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    set.call(input, "Ops");
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await click(host.querySelector('[aria-label="Add section"]'));
  assert.deepEqual(putsTo("/api/settings"), [{ sections: [HOME, "Work", "Ops"] }]);
  // Reorder: the second section moves earlier
  gateway.calls = [];
  await click(host.querySelector('[aria-label="Move Work earlier"]'));
  assert.deepEqual(putsTo("/api/settings"), [{ sections: ["Work", HOME, "Ops"] }], "an empty section keeps its place");
  // Delete: its bots go to no section, then the name leaves the list
  gateway.calls = [];
  await click(host.querySelector('[aria-label="Delete Work"]'));
  assert.deepEqual(putsTo("/api/bots/dev"), [{ section: null }]);
  assert.deepEqual(putsTo("/api/bots/pesquisa"), [{ section: null }]);
  assert.deepEqual(putsTo("/api/settings"), [{ sections: [HOME, "Ops"] }]);
});

test("deleting a saved section never saves a section only a bot names", async () => {
  // Work is not saved: it is on the map only because Dev and Pesquisa name it.
  useApp.setState({ settings: { sections: [HOME], beta: {} } });
  await render();
  await click(byText("Edit sections"));
  await click(host.querySelector(`[aria-label="Delete ${HOME}"]`));
  assert.deepEqual(putsTo("/api/settings"), [{ sections: [] }]);
});

test("deleting a section takes every bot out of it, hidden ones too", async () => {
  // Saúde is hidden: the map doesn't draw it, but it still names Home & life.
  const state = useApp.getState();
  useApp.setState({ bots: { ...state.bots, saude: { ...state.bots.saude, hidden: true } } });
  await render();
  await click(byText("Edit sections"));
  await click(host.querySelector(`[aria-label="Delete ${HOME}"]`));
  const moved = gateway.calls
    .filter((call) => call.method === "PUT" && call.path.startsWith("/api/bots/") && call.body?.section === null)
    .map((call) => call.path.slice("/api/bots/".length))
    .toSorted();
  assert.deepEqual(moved, ["casa", "financas", "saude"]);
});

test("a reorder made while a new section is still saving keeps the new section", async () => {
  // The first settings save hangs until the test lets it through.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let first = true;
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    if (input === "/api/settings" && init.method === "PUT" && first) {
      first = false;
      await held;
    }
    return answer(input, init);
  }) as typeof fetch;
  await render();
  await click(byText("Edit sections"));
  const input = host.querySelector<HTMLInputElement>('input[aria-label="New section name"]')!;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    set.call(input, "Ops");
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await click(host.querySelector('[aria-label="Add section"]'));
  // "Ops" is not saved yet; Work moves earlier meanwhile.
  await click(host.querySelector('[aria-label="Move Work earlier"]'));
  await act(async () => {
    release();
    await flush();
    await flush();
  });
  assert.deepEqual(putsTo("/api/settings").at(-1), { sections: ["Work", HOME, "Ops"] });
  assert.deepEqual(useApp.getState().settings?.sections, ["Work", HOME, "Ops"]);
});

test("dragging a bot into a section moves it, and out of every section takes it back", async () => {
  await render();
  assert.equal(node("atlas")!.getAttribute("draggable"), "false", "a lead stays on top");
  assert.equal(node("dev")!.getAttribute("draggable"), "true");
  await fire(node("dev"), "dragstart");
  await fire(team(HOME), "dragover");
  assert.equal(team(HOME)!.dataset.over, "true", "the section lights up as a drop target");
  await fire(team(HOME), "drop");
  assert.deepEqual(putsTo("/api/bots/dev"), [{ section: HOME, pinned: false }]);
  assert.deepEqual(
    buttonsOf(team(HOME)!).map((el) => el.dataset.bot),
    ["casa", "dev", "financas", "saude"],
  );
  // The strip takes it out of its section.
  await fire(node("casa"), "dragstart");
  await fire(host.querySelector('section[aria-label="No section"]'), "dragover");
  await fire(host.querySelector('section[aria-label="No section"]'), "drop");
  assert.deepEqual(putsTo("/api/bots/casa"), [{ section: null, pinned: false }]);
  // Something dropped with nothing being dragged does nothing.
  gateway.calls = [];
  await fire(team("Work"), "drop");
  assert.deepEqual(gateway.calls, []);
});

test("the panel's section picker moves a bot too, which is how a phone does it", async () => {
  await render();
  await click(node("test"));
  const select = panel()!.querySelector<HTMLButtonElement>('[role="combobox"]')!;
  await click(select);
  assert.deepEqual(
    [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent),
    ["No section", HOME, "Work"],
  );
  await click(document.querySelector('[role="option"][data-value="Work"]'));
  assert.deepEqual(putsTo("/api/bots/test"), [{ section: "Work", pinned: false }]);
  await click(node("atlas"));
  assert.ok(!panel()!.querySelector('[role="combobox"]'), "a lead has no section to pick");
});

test("on a phone the chart stacks, the panel follows it, and only the pinned bot's lines are drawn", async () => {
  week();
  await render({ narrow: true });
  assert.equal(host.querySelector("[data-layout]")!.getAttribute("data-layout"), "narrow");
  assert.ok(host.querySelector("[data-layout]")!.compareDocumentPosition(panel()!) & 4, "the panel is below the chart");
  assert.ok(host.querySelector('button[aria-label="Back"]'), "the header has a back arrow");
  assert.deepEqual(lines(), [], "nothing is tangled before a bot is picked");
  await click(node("dev"));
  assert.deepEqual(
    lines()
      .map(([id]) => id)
      .toSorted(),
    ["atlas|dev", "dev|pesquisa"],
  );
  assert.equal(panel()!.querySelector("h2")!.textContent, "Dev");
  assert.ok(host.querySelector("button[aria-pressed]"), "controls are buttons");
});

test("with one or two bots the map asks for a team instead of drawing one", async () => {
  useApp.setState({ bots: { atlas: roster().atlas, dev: roster().dev } });
  await render();
  assert.match(host.textContent!, /The map shows up with a team/);
  assert.match(host.textContent!, /Add a coder or a researcher and Atlas can hand them work/);
  assert.ok(!host.querySelector('[role="group"][aria-label="Range"]'));
  assert.ok(!host.querySelector("path[data-line]"));
  await click(byText("Add a bot"));
  assert.equal(useApp.getState().dialog, "new-bot");
});

test("when the exchanges can't be read the chart still draws and says so, with a way to retry", async () => {
  gateway.failTalk = true;
  gateway.rooms = [];
  globalThis.fetch = async (input: string, init?: RequestInit) =>
    input === "/api/rooms" ? new Response("{}", { status: 500 }) : answer(input, init);
  await render();
  assert.equal(
    host.querySelector('[role="status"]')!.textContent!.replace(/\s+/g, " "),
    "Couldn't load exchangesRetry",
  );
  assert.deepEqual(
    buttonsOf(team("Work")!).map((el) => el.dataset.bot),
    ["dev", "pesquisa"],
    "the structure is still there",
  );
  assert.deepEqual(
    lines().map(([, kind]) => kind),
    Array(5).fill("reports"),
  );
  week();
  gateway.failTalk = false;
  globalThis.fetch = answer;
  await click(byText("Retry"));
  await act(async () => {
    await flush();
    await flush();
  });
  assert.ok(!host.querySelector('[role="status"]'));
  assert.deepEqual(chips(), { "atlas|dev": "⇆ 3", "dev|pesquisa": "⇆ 1" });
});

test("an answer without the messages list counts as a failed source, not a crash", async () => {
  // An older gateway, or a stub, can answer 200 with another shape: the chart still draws, with the failure shown.
  gateway.rooms = [];
  globalThis.fetch = async (input: string, init?: RequestInit) =>
    input === "/api/bot-talk"
      ? json({})
      : input === "/api/rooms"
        ? new Response("{}", { status: 500 })
        : answer(input, init);
  await render();
  assert.equal(
    host.querySelector('[role="status"]')!.textContent!.replace(/\s+/g, " "),
    "Couldn't load exchangesRetry",
  );
  assert.deepEqual(
    lines().map(([, kind]) => kind),
    Array(5).fill("reports"),
  );
});

test("an answer with a malformed message drops that message, not the page", async () => {
  week();
  const { id, from, to, at } = messageFor("m7", "atlas", "dev", ago(HOUR));
  gateway.messages = [
    null,
    { id, from, to, at },
    { ...messageFor("m8", "atlas", "dev", ago(HOUR)), at: 7 },
    ...gateway.messages,
  ];
  await render();
  assert.ok(!host.querySelector('[role="status"]'));
  assert.deepEqual(chips(), { "atlas|dev": "⇆ 3", "dev|pesquisa": "⇆ 1" });
});

test("while the gateway is still counting a bot's messages the page says how many", async () => {
  gateway.unread = ["dev", "pesquisa"];
  await render();
  const note = host.querySelector('[role="status"]')!;
  assert.match(note.textContent!, /Still counting messages for 2 bots\./);
  assert.ok(note.closest("header p"), "a quiet note in the header's line, not a strip across the page");
  assert.ok(note.closest(".kin-shimmer-text"), "it shimmers while it counts");
  assert.ok(!host.querySelector("header + [role='status']"), "no banner under the header");
});

test("the side panel slides in again for each bot it follows", async () => {
  week();
  await render();
  const first = panel()!;
  assert.ok(first.classList.contains("kin-map-panel"));
  await click(node("dev"));
  const second = panel()!;
  assert.ok(first !== second, "a new panel element runs the entrance for the bot picked");
  assert.match(second.getAttribute("aria-label")!, /^Dev/);
});

test("with 20 bots the chart keeps every bot, and the busy ones don't bury the lines", async () => {
  const many = roster();
  for (let i = 0; i < 13; i++) many[`b${i}`] = botOf(`b${i}`, `Bot ${i}`, "blue", { section: i % 2 ? "Work" : HOME });
  useApp.setState({ bots: many });
  gateway.messages = Array.from({ length: 13 }, (_, i) => messageFor(`x${i}`, "atlas", `b${i}`, ago(HOUR * (i + 1))));
  await render();
  assert.equal(host.querySelectorAll("button[data-bot]").length, 20);
  assert.equal(host.querySelectorAll("path[data-line]").length, 18, "a line from the lead to each of the 18 team bots");
  assert.deepEqual(chips(), {}, "past ten lines with a count none is drawn until a bot is looked at");
  await click(node("b3"));
  assert.deepEqual(Object.keys(chips()), ["atlas|b3"]);
});

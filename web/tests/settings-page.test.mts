// The Settings page (delivery 8), driven the way a person does: mounted for real in happy-dom with the gateway
// answered by the test. How it opens (the old call sites, ⌘,, a deep link, history), every row of every section, search,
// what each field shows while it saves (saving, saved, error and Try again, writes kept in order), and the phone.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";
import { rowsOf, SECTIONS, type Env } from "../src/lib/kinbot/settingsModel.ts";

const channels: MessageChannel[] = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://settings.test/", width: 1440, height: 900 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "location",
  "history",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLSelectElement",
  "FormData",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "PointerEvent",
  "KeyboardEvent",
  "FocusEvent",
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
// A browser that can go full screen, so the row that needs it is on the page.
Object.defineProperty(document, "fullscreenEnabled", { configurable: true, value: true });
document.documentElement.requestFullscreen = () => Promise.resolve();

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "settings-entry",
      resolveId: (id) => (id.endsWith("virtual:settings") ? "\0settings" : undefined),
      load: (id) =>
        id === "\0settings"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { SettingsPage } from ${JSON.stringify(`${src}components/kinbot/SettingsPage.tsx`)};
             export { SettingsDialog } from ${JSON.stringify(`${src}components/SettingsDialog.tsx`)};
             export { settingsShortcut } from ${JSON.stringify(`${src}lib/kinbot/settingsShortcut.ts`)};
             export { navigationFor, navigationUrl, readNavigation, restoreNavigation } from ${JSON.stringify(`${src}lib/navigation.ts`)};
             export { openRoute } from ${JSON.stringify(`${src}store/authSlice.ts`)};
             export { openDialog, openSettings, useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { useAccount, resetAccountForTest } from ${JSON.stringify(`${src}lib/kinbot/account/accountStore.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:settings", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "settings-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  createRoot,
  SettingsPage,
  SettingsDialog,
  settingsShortcut,
  navigationFor,
  navigationUrl,
  readNavigation,
  restoreNavigation,
  openRoute,
  openDialog,
  openSettings,
  useApp,
  useAccount,
  resetAccountForTest,
} = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

type Req = { url: string; method: string; body: Record<string, unknown> | undefined };
type Gate = { promise: Promise<void>; open: () => void };
const gate = (): Gate => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
};

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
let requests: Req[];
let settings: Record<string, unknown>;
/** What the gateway does with one request. A test replaces it to hold a save, or to fail it. */
let handle: (req: Req) => Promise<Response>;

const CLOUD = {
  provider: "openai",
  model: "gpt-4o-transcribe",
  models: { openai: "gpt-4o-transcribe", gemini: "gemini-3-flash" },
  options: { openai: ["gpt-4o-transcribe", "gpt-live-transcribe"], gemini: ["gemini-3-flash"] },
  hasKey: { openai: true, gemini: false },
};
const noWeek = { monthUsd: 0, monthTokens: 0, monthUnpricedTokens: 0, week: [0, 0, 0, 0, 0, 0, 0] };
const PLAN_USAGE = {
  settings: { unit: "percent", warnAt: 80, pauseAt: 100, plans: {}, apiLimits: {} },
  rate: { usdBrl: 5.5, at: "2026-12-01T00:00:00.000Z", source: "default" },
  facts: {
    today: "2026-12-12",
    zone: "UTC",
    since: null,
    weekDays: ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"],
    makers: { claude: noWeek, openai: noWeek, gemini: noWeek, other: noWeek },
    bots: [],
  },
};
const defaultHandler = async (req: Req): Promise<Response> => {
  if (req.url === "/api/settings") {
    if (req.method === "PUT") settings = { ...settings, ...(req.body as object) };
    return Response.json(settings);
  }
  if (req.url === "/api/voice/cloud") return Response.json(CLOUD);
  if (req.url === "/api/voice/service")
    return Response.json({
      configured: false,
      enabled: false,
      url: null,
      host: null,
      model: null,
      keyLast4: null,
      lastTest: null,
    }); // (#75) Settings › Voice
  if (req.url === "/t3/.well-known/t3/environment")
    return Response.json({ label: "Test computer", serverVersion: "1.2.3", orchestrationProtocolVersion: 2 });
  if (req.url === "/api/vault") return Response.json({ items: [] });
  if (req.url === "/api/organizations")
    // (#306) Settings › Organization: the install's one organization
    return Response.json({
      organizations: [
        {
          id: "org_000000000001",
          name: "Personal",
          personal: true,
          renamed: false,
          createdAt: "2026-12-14T00:00:00.000Z",
          color: "teal",
          logo: null,
          bots: 0,
          rooms: 0,
        },
      ],
      current: "org_000000000001",
      placement: { bots: {}, rooms: {} },
    });
  if (req.url.startsWith("/api/plan-usage")) return Response.json(PLAN_USAGE); // (#290) Settings › Usage and limits
  if (req.url === "/api/channels")
    return Response.json({
      telegram: {
        connected: true,
        bot: { id: "1", username: "AtlasBot", name: "Atlas" },
        owner: { name: "Ana", pairedAt: "2026-12-12T10:00:00.000Z" },
        pairing: null,
        needsYou: false,
        voice: true,
        answers: null,
        connectedAt: "2026-12-12T10:00:00.000Z",
        link: { state: "ok", error: null, lastOkAt: null },
        waiting: 0,
        working: 0,
        toSend: 0,
        lastReceivedAt: null,
      },
      whatsapp: {
        stage: "on",
        session: true,
        owner: { name: "Ana", number: "+5511987654321", pairedAt: "2026-12-12T10:00:00.000Z" },
        linkedAt: "2026-12-12T10:00:00.000Z",
        dropped: null,
        needsYou: false,
        voice: true,
        answers: null,
        qr: null,
        link: { state: "ok", error: null, lastOkAt: null },
        waiting: 0,
        working: 0,
        toSend: 0,
        lastReceivedAt: null,
      },
    }); // (#74) Settings › Channels, Telegram and WhatsApp connected
  return Response.json({ error: "Not part of this test" }, { status: 503 });
};
const bot = (slug: string, extra = {}) => ({
  slug,
  name: slug[0].toUpperCase() + slug.slice(1),
  label: "Bot",
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  color: "#4f9cf9",
  shape: "ball",
  createdAt: "2026-01-01T00:00:00Z",
  workspaceRoot: `/example/bots/${slug}`,
  section: null,
  ...extra,
});
const BASE_SETTINGS = {
  userName: "Person",
  theme: "dark",
  palette: "amoled",
  accent: "bot",
  timezone: "",
  autoReview: true,
  chatPermissions: true,
  rules: { alwaysAsk: ["Ask before buying"], allowWithoutAsking: [] },
  sections: ["Work"],
  defaultModel: null,
  beta: { projects: false },
  desktop: null,
};

beforeEach(() => {
  requests = [];
  resetAccountForTest();
  // The installs these tests start from are the ones from before accounts: Your account shows the name as it was kept.
  useAccount.setState({
    state: {
      status: "none",
      signedIn: false,
      needs: null,
      known: null,
      person: null,
      canCreate: true,
      appPassword: true,
      insecure: false,
      retryAfterMs: 0,
    },
  });
  settings = structuredClone(BASE_SETTINGS);
  handle = defaultHandler;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const req = { url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined };
    requests.push(req);
    return handle(req);
  }) as typeof fetch;
  window.happyDOM.setURL("http://settings.test/");
  useApp.setState({
    settings,
    settingsSection: null,
    settingsPane: "general",
    page: null,
    dialog: null,
    bots: { atlas: bot("atlas", { primary: true }), dev: bot("dev", { section: "Work", adopted: true }) },
    providers: [],
    connection: "open",
    botsRoot: "/example/bots",
    machines: [],
    vault: null,
    runtimeFeatures: { ...useApp.getState().runtimeFeatures, voiceTranscription: true },
  });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const settle = async () => {
  for (let round = 0; round < 3; round++)
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};
const render = async (narrow = false, onBack: () => void = () => {}) => {
  await act(async () => root.render(h(SettingsPage, { narrow, onBack })));
  await settle();
};
const open = async (section: string | null, narrow = false, onBack?: () => void) => {
  useApp.setState({ page: "settings", settingsSection: section });
  await render(narrow, onBack);
};
const $ = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = document) =>
  scope.querySelector<T>(selector);
const $$ = (selector: string, scope: ParentNode = document) => [...scope.querySelectorAll<HTMLElement>(selector)];
const row = (id: string) => $(`[data-setting="${id}"]`)!;
const labeled = <T extends Element = HTMLElement>(label: string, scope: ParentNode = document) =>
  $<T>(`[aria-label="${label}"]`, scope);
const click = async (el: Element | null | undefined) => {
  assert.ok(el, "the control exists");
  await act(async () => (el as HTMLElement).click());
};
const button = (text: string, scope: ParentNode = document) =>
  $$("button", scope).find((el) => el.textContent?.trim() === text);
const type = async (el: HTMLElement, value: string) =>
  act(async () => {
    const prototype =
      el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
const blur = async (el: HTMLElement) => act(async () => el.blur());
const press = async (el: HTMLElement, key: string) =>
  act(async () => void el.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
// The app's list (components/kinbot/Select): press the trigger, then the option, which is in <body>.
const choose = async (label: string, value: string) => {
  await click(labeled(label));
  await click($(`[role="option"][data-value="${value}"]`));
};
const puts = () => requests.filter((req) => req.url === "/api/settings" && req.method === "PUT");
const searchSummary = () => $("[role=status][aria-live=polite][data-search-summary]");
const cloudWrites = () => requests.filter((req) => req.url === "/api/voice/cloud" && req.method !== "GET");
const status = (id: string) =>
  row(id).querySelector("[role=status], [role=alert]")?.textContent?.replace(/\s+/g, " ").trim() ?? "";

// ---------- how it opens ----------

test("every place that opened the modal opens the page, on the section it asked for", () => {
  openDialog("settings");
  assert.equal(useApp.getState().page, "settings");
  assert.equal(useApp.getState().dialog, null, "the modal is not used");
  assert.equal(useApp.getState().settingsSection, "general", "the pane the store held (General) is the section");

  // What Details, the account menu, the model picker, the mobile dialog and the update notice set before they open it.
  const asked: [string, string][] = [
    ["usage", "usage"],
    ["notifications", "notifications"],
    ["models", "models"],
    ["access", "remote-access"],
    ["updates", "updates"],
    ["mcp", "connectors"],
  ];
  for (const [pane, section] of asked) {
    useApp.setState({ page: null, settingsPane: pane });
    openDialog("settings");
    assert.equal(useApp.getState().settingsSection, section, pane);
    assert.equal(useApp.getState().page, "settings");
  }
  // The phone's account button asks for the overview: no section, so the list.
  useApp.setState({ page: null, settingsPane: "overview" });
  openDialog("settings");
  assert.equal(useApp.getState().settingsSection, null);
  // And the page keeps nothing of the request: the next plain open asks for nothing in particular.
  assert.equal(useApp.getState().settingsPane, "overview");
});

test("the other dialogs still open as dialogs", () => {
  openDialog("search");
  assert.equal(useApp.getState().dialog, "search");
  assert.equal(useApp.getState().page, null);
});

test("opening Settings closes what was open over the page and shows no chat", () => {
  useApp.setState({ dialog: "search", detailsOpen: true, exchangeBotSlug: "dev" });
  openSettings("vault");
  const state = useApp.getState();
  assert.deepEqual(
    [state.page, state.dialog, state.detailsOpen, state.exchangeBotSlug, state.settingsSection],
    ["settings", null, false, null, "vault"],
  );
});

test("⌘, opens the page from anywhere and, on the page, moves to the search", async () => {
  settingsShortcut();
  assert.equal(useApp.getState().page, "settings");
  await render();
  assert.notEqual(document.activeElement, labeled("Search settings"));
  settingsShortcut();
  assert.equal(document.activeElement, labeled("Search settings"));
});

const route = (section: string | null, narrow = false) =>
  navigationFor(
    {
      selected: null,
      selectedThreadId: null,
      exchangeBotSlug: null,
      detailsOpen: false,
      dialog: null,
      page: "settings",
      settingsSection: section,
    },
    narrow,
  );

test("the page is a route: its URL, history entries, and the modal's old entries", () => {
  assert.deepEqual(route("vault"), { view: "settings", section: "vault" });
  assert.deepEqual(route(null), { view: "settings", section: null });
  assert.deepEqual(
    route("access"),
    { view: "settings", section: "remote-access" },
    "an old pane id is read as its section",
  );
  assert.equal(navigationUrl(route("vault"), "/"), "/?page=settings&section=vault");
  assert.equal(navigationUrl(route(null), "/"), "/?page=settings");
  assert.deepEqual(readNavigation({ view: "settings", section: "beta" }), { view: "settings", section: "beta" });
  assert.deepEqual(readNavigation({ view: "settings", section: "nonsense" }), { view: "settings", section: null });
  assert.deepEqual(readNavigation({ view: "settings" }), { view: "settings", section: null });
  assert.deepEqual(restoreNavigation({ view: "settings", section: "models" }, {}), {
    page: "settings",
    settingsSection: "models",
    projectItemId: null,
    exchangeBotSlug: null,
    dialog: null,
    detailsOpen: false,
  });
  // A history entry saved while Settings was a modal brings the page back.
  const old = readNavigation({ view: "overlay", slug: null, threadId: null, details: false, dialog: "settings" });
  assert.equal(restoreNavigation(old, {}).page, "settings");
  assert.equal(restoreNavigation(old, {}).dialog, null);
  // On a phone the section is a screen of its own: a section and no section are different history entries.
  assert.notDeepEqual(route("vault", true), route(null, true));
});

test("a deep link opens the page on its section", () => {
  window.happyDOM.setURL("http://settings.test/?page=settings&section=vault");
  openRoute([], []);
  assert.equal(useApp.getState().page, "settings");
  assert.equal(useApp.getState().settingsSection, "vault");
  useApp.setState({ page: null, settingsSection: null });
  window.happyDOM.setURL("http://settings.test/?page=settings");
  openRoute([], []);
  assert.deepEqual([useApp.getState().page, useApp.getState().settingsSection], ["settings", null]);
  useApp.setState({ page: null });
  window.happyDOM.setURL("http://settings.test/?page=settings&section=access");
  openRoute([], []);
  assert.equal(useApp.getState().settingsSection, "remote-access", "an old link to a pane works");
});

// ---------- the page ----------

test("the side navigation: four groups and Advanced, twenty-four sections, the open one marked", async () => {
  await open("appearance");
  const nav = $("nav[aria-label='Settings sections']")!;
  assert.deepEqual(
    $$("[role=group]", nav).map((group) => [
      group.getAttribute("aria-label"),
      $$("button", group).map((b) => b.textContent!.replace("New", "").trim()),
    ]),
    [
      [
        "You",
        [
          "Your account",
          "Organization",
          "People",
          "Roles",
          "Team usage",
          "Log",
          "General",
          "Appearance",
          "Notifications",
          "Voice",
        ],
      ],
      ["Bots", ["Bots", "Permissions", "Models", "Usage and limits"]],
      ["Access", ["Connectors", "Vault", "Remote access", "Channels"]],
      ["System", ["Updates"]],
      ["Advanced", ["Advanced", "Room router", "Machines", "Computer", "Usage stats", "Beta"]],
    ],
  );
  // Advanced is closed until it is asked for: what it holds can't take the focus.
  const advanced = $("[data-advanced-toggle]", nav)!;
  assert.equal(advanced.getAttribute("aria-expanded"), "false");
  assert.ok($("#kin-advanced-sections > div", nav)!.hasAttribute("inert"));
  await click(advanced);
  assert.equal(advanced.getAttribute("aria-expanded"), "true");
  assert.ok(!$("#kin-advanced-sections > div", nav)!.hasAttribute("inert"));
  assert.equal($("[aria-current=page]", nav)!.textContent, "Appearance");
  assert.equal($("h1")!.textContent, "Appearance");
  assert.match(document.body.textContent!, /Changes show right away/);
  await click($("[data-section=beta]", nav));
  assert.equal(useApp.getState().settingsSection, "beta", "picking a section is a navigation step");
  assert.equal($("h1")!.textContent, "Beta");
});

test("Advanced closes and opens by hand while one of its sections is the open one", async () => {
  await open("beta");
  const advanced = $("[data-advanced-toggle]")!;
  assert.equal(advanced.getAttribute("aria-expanded"), "true", "its open section is in view");
  await click(advanced);
  assert.equal(advanced.getAttribute("aria-expanded"), "false");
  await click(advanced);
  assert.equal(advanced.getAttribute("aria-expanded"), "true");
});

test("with no section chosen a wide screen shows the first, Your account, with the name", async () => {
  await open(null);
  assert.equal($("h1")!.textContent, "Your account");
  assert.ok(row("account.name"));
});

test("Updates says New while a newer version waits", async () => {
  handle = async (req) =>
    req.url.startsWith("/api/system")
      ? Response.json({
          version: "0.1.29",
          updateAvailable: true,
          installed: true,
          service: true,
          latest: { version: "0.2.0", notes: "", url: "" },
        })
      : defaultHandler(req);
  await open("general");
  assert.equal($("[data-section=updates] [data-badge=new]")?.textContent, "New");
  assert.ok(!$("[data-section=vault] [data-badge=new]"));
});

test("a page that opens before the settings arrive waits, and one with no connection is read-only", async () => {
  useApp.setState({ settings: null });
  await open("account");
  assert.ok($("[role=status]:not([data-search-summary])"));
  assert.ok(!row("account.name"));
  useApp.setState({ settings, connection: "closed" });
  await render();
  assert.match(document.body.textContent!, /Offline · settings are read-only/);
  assert.ok($("fieldset")!.hasAttribute("disabled"), "every control sits in a disabled fieldset");
});

// ---------- every row is on the page ----------

for (const section of SECTIONS) {
  test(`${section.label} shows every row the model lists for it`, async () => {
    // Your account, on these installs from before accounts, lists the name and its invitation.
    const EVERYTHING: Env =
      section.id === "account"
        ? { "no-account": true, "sign-out": true }
        : {
            fullscreen: true,
            "t3-transcription": true,
            "main-profile": true,
            "cloud-provider": true,
            "cloud-model": true,
          };
    // Beta's profiles row is not on a profile other than the first; this test runs on the first.
    await open(section.id);
    const shown = $$("[data-setting]").map((el) => el.dataset.setting);
    for (const entry of rowsOf(section, EVERYTHING))
      assert.ok(shown.includes(entry.id), `${section.id}: ${entry.id} is on the page (${shown.join(", ")})`);
    for (const id of shown)
      assert.ok(
        section.rows.some((entry) => entry.id === id),
        `${section.id}: ${id} is a row of the model`,
      );
    assert.equal($("h1")!.textContent, section.label);
    assert.ok(document.body.textContent!.includes(section.subtitle));
    // The words on the page are the model's.
    for (const entry of rowsOf(section, EVERYTHING))
      assert.ok(
        row(entry.id).textContent!.includes(entry.label) ||
          ["bots.list", "bots.skills"].includes(entry.id) ||
          row(entry.id).getAttribute("aria-label") === entry.label,
        entry.id,
      );
  });
}

// ---------- search ----------

test("search filters the nav and lights up the matching rows by label and helper", async () => {
  await open("general");
  await type(labeled<HTMLInputElement>("Search settings")!, "theme");
  const nav = $("nav[aria-label='Settings sections']")!;
  assert.deepEqual(
    $$("[data-section]", nav).map((b) => b.dataset.section),
    ["appearance"],
  );
  assert.equal($("h1")!.textContent, "Appearance", "the page follows to what is left");
  assert.equal(row("appearance.theme").dataset.match, "true");
  assert.ok(!row("appearance.accent").dataset.match);
  assert.equal($$("mark", row("appearance.theme")).map((m) => m.textContent!.toLowerCase())[0], "theme");

  // A word that is only in a helper finds the row, and the helper is the lit text.
  await type(labeled<HTMLInputElement>("Search settings")!, "after a tap");
  assert.deepEqual(
    $$("[data-section]", nav).map((b) => b.dataset.section),
    ["appearance"],
  );
  assert.equal(row("appearance.fullscreen").dataset.match, "true");
  assert.ok($$("mark", row("appearance.fullscreen")).length > 0);
});

test("a search keeps its words while another section is picked, and Escape or × clears it", async () => {
  await open("general");
  await type(labeled<HTMLInputElement>("Search settings")!, "model");
  const nav = $("nav[aria-label='Settings sections']")!;
  assert.deepEqual(
    $$("[data-section]", nav).map((b) => b.dataset.section),
    ["general", "voice", "bots", "models", "usage", "room-router"], // Voice's service row and the reserve model say "model"
  );
  await click($("[data-section=models]", nav));
  assert.equal(row("models.default").dataset.match, "true");
  await press(labeled("Search settings")!, "Escape");
  assert.equal(labeled<HTMLInputElement>("Search settings")!.value, "");
  assert.equal($$("[data-section]", nav).length, 24);
  assert.ok(!row("models.default").dataset.match);
  await type(labeled<HTMLInputElement>("Search settings")!, "xyz");
  await click(labeled("Clear search"));
  assert.equal($$("[data-section]", nav).length, 24);
});

test("search finds the cloud transcription key and model once the gateway has answered", async () => {
  await open("appearance");
  const nav = $("nav[aria-label='Settings sections']")!;
  await type(labeled<HTMLInputElement>("Search settings")!, "API key");
  assert.deepEqual(
    $$("[data-section]", nav).map((b) => b.dataset.section),
    ["general"],
  );
  assert.equal($("h1")!.textContent, "General");
  assert.equal(row("general.cloud-key").dataset.match, "true");
  await type(labeled<HTMLInputElement>("Search settings")!, "transcription model");
  assert.deepEqual(
    $$("[data-section]", nav).map((b) => b.dataset.section),
    ["general"],
  );
  assert.equal(row("general.cloud-model").dataset.match, "true");
  assert.ok($$("mark", row("general.cloud-model")).length > 0);
});

test("a search says politely how much it found, as the words change", async () => {
  await open("general");
  assert.ok(searchSummary(), "the live region is there before anything is typed");
  assert.equal(searchSummary()!.textContent, "");
  await type(labeled<HTMLInputElement>("Search settings")!, "theme");
  assert.equal(searchSummary()!.textContent, "2 settings in 1 section");
  await type(labeled<HTMLInputElement>("Search settings")!, "model");
  assert.equal(searchSummary()!.textContent, "9 settings in 6 sections");
  await type(labeled<HTMLInputElement>("Search settings")!, "dark mode");
  assert.equal(searchSummary()!.textContent, "", "no results has its own status");
});

test("a search with no result says so, and what to do", async () => {
  await open("general");
  await type(labeled<HTMLInputElement>("Search settings")!, "dark mode");
  assert.equal($$("[data-section]").length, 0);
  assert.match(document.body.textContent!, /Nothing matches “dark mode”/);
  assert.match(document.body.textContent!, /Try fewer words/);
});

// ---------- every field saves where it stands ----------

test("a text field saves when it loses focus, not on a keystroke: Saving…, then Saved", async () => {
  await open("account");
  const input = labeled<HTMLInputElement>("Your name")!;
  input.focus();
  const held = gate();
  handle = async (req) => {
    if (req.method === "PUT") await held.promise;
    return defaultHandler(req);
  };
  await type(input, "Ana");
  await type(input, "Ana María");
  assert.equal(puts().length, 0, "nothing is sent while typing");
  assert.equal(status("account.name"), "");
  await blur(input);
  assert.deepEqual(
    puts().map((req) => req.body),
    [{ userName: "Ana María" }],
  );
  assert.equal(status("account.name"), "Saving…");
  assert.ok(!status("account.invite"), "only the field that changed shows it");
  await act(async () => held.open());
  await settle();
  assert.equal(status("account.name"), "Saved");
  assert.equal(labeled<HTMLInputElement>("Your name")!.value, "Ana María");
  assert.equal(settings.userName, "Ana María");
});

test("Enter saves a text field, Escape puts the saved text back, and a value that didn't change sends nothing", async () => {
  await open("account");
  const input = labeled<HTMLInputElement>("Your name")!;
  input.focus();
  await type(input, "Nova");
  await press(input, "Escape");
  assert.equal(labeled<HTMLInputElement>("Your name")!.value, "Person");
  await blur(input);
  assert.equal(puts().length, 0);
  input.focus();
  await type(input, "Nova");
  await press(input, "Enter");
  await settle();
  assert.deepEqual(
    puts().map((req) => req.body),
    [{ userName: "Nova" }],
  );
  assert.equal(status("account.name"), "Saved");
});

test("a save that fails keeps what was typed, says why and offers Try again", async () => {
  await open("account");
  const input = labeled<HTMLInputElement>("Your name")!;
  input.focus();
  handle = async (req) =>
    req.url === "/api/settings" && req.method === "PUT"
      ? Response.json({ error: "Kinbot's engine didn't answer" }, { status: 502 })
      : defaultHandler(req);
  await type(input, "Ana");
  await blur(input);
  await settle();
  assert.equal(status("account.name"), "Couldn't save · Kinbot's engine didn't answer Try again");
  assert.equal(labeled<HTMLInputElement>("Your name")!.value, "Ana", "what was typed stays");
  assert.ok(!status("account.invite"), "nowhere else");
  handle = defaultHandler;
  await click(button("Try again", row("account.name")));
  await settle();
  assert.equal(status("account.name"), "Saved");
  assert.equal(settings.userName, "Ana");
  assert.equal(puts().length, 2, "the same write, sent again");
});

test("a switch and a select save on change and show their own state", async () => {
  await open("permissions");
  await click(labeled("Chats can give permissions"));
  await settle();
  assert.deepEqual(
    puts().map((req) => req.body),
    [{ chatPermissions: false }],
  );
  assert.equal(status("permissions.chat-permissions"), "Saved");
  await choose("Approvals", "full");
  await settle();
  assert.equal(puts().length, 1, "Full access asks first");
  await click(button("Make it the default"));
  await settle();
  assert.deepEqual(puts().at(-1)!.body, {
    autoReview: false,
    confirmFullAccess: true,
    confirmedBots: ["atlas", "dev"],
  });
  assert.equal(status("permissions.default"), "Saved");
  assert.equal(labeled("Approvals")!.getAttribute("data-value"), "full");
});

test("the isolation switch turns the sandbox on through the gateway and says when the gateway can't", async () => {
  let state: Record<string, unknown> = { supported: true, enabled: false, active: false, wrappers: [], error: null };
  const isolation = async (req: Req) => {
    if (req.url !== "/api/isolation") return defaultHandler(req);
    if (req.method === "PUT") {
      if ((req.body as { enabled: boolean }).enabled === false) {
        state = { ...state, error: "T3 said no" }; // the gateway keeps the reason, so the next read shows it
        return Response.json(state, { status: 502 });
      }
      state = { ...state, enabled: true, active: true, wrapper: "/h/.kinbot/bin/kinbot-claude" };
    }
    return Response.json(state);
  };
  handle = isolation;
  await open("permissions");
  await settle();
  assert.match(row("permissions.isolation").parentElement!.textContent!, /Off\./);
  // What turning it on changes for bots is said before the person turns it on.
  assert.match(
    row("permissions.isolation").parentElement!.textContent!,
    /can only write inside their own folder \(on Linux they also can't reach servers on this computer, localhost\)/,
  );
  // And what it doesn't do: it lowers the risk, it doesn't make reaching the secrets impossible.
  assert.match(row("permissions.isolation").parentElement!.textContent!, /It lowers the risk, it doesn't remove it/);
  assert.match(row("permissions.isolation").parentElement!.textContent!, /bots on Codex aren't isolated/);
  assert.match(
    row("permissions.isolation").parentElement!.textContent!,
    /bots use the engine's tools only on their own conversations/,
  );
  // It ships as experimental: the tag beside the title, and the plain sentence under it.
  assert.equal(row("permissions.isolation").querySelector("[data-setting-tag]")?.textContent, "Experimental");
  assert.match(row("permissions.isolation").textContent!, /doesn't remove it: a bot still runs as your user\./);
  await click(labeled("Isolate bots from Kinbot's secrets"));
  await settle();
  assert.equal(status("permissions.isolation"), "Saved");
  assert.match(row("permissions.isolation").parentElement!.textContent!, /On\. Claude Code sessions that start now/);
  await click(labeled("Isolate bots from Kinbot's secrets"));
  await settle();
  assert.equal(status("permissions.isolation"), "Couldn't save · T3 said no");
  const note = $("[data-isolation]")!;
  assert.equal(note.getAttribute("role"), "alert");
});

test("with access keys already here, the isolation switch asks about them first", async () => {
  let state: Record<string, unknown> = { supported: true, enabled: false, active: false, wrappers: [], error: null };
  const asked: unknown[] = [];
  const key = {
    id: "a",
    name: "discord",
    scope: { rooms: "all" },
    createdAt: "2026-12-01T10:00:00Z",
    lastUsedAt: null,
  };
  handle = async (req: Req) => {
    if (req.url === "/api/account/keys") return Response.json({ keys: [key] });
    if (req.url !== "/api/isolation") return defaultHandler(req);
    if (req.method !== "PUT") return Response.json(state);
    asked.push((req.body as { keys?: unknown }).keys);
    if (!(req.body as { keys?: unknown }).keys)
      return Response.json({ error: "x", code: "keys-found" }, { status: 409 });
    state = { ...state, enabled: true, active: true };
    return Response.json(state);
  };
  await open("permissions");
  await settle();
  await click(labeled("Isolate bots from Kinbot's secrets"));
  await settle();
  assert.match($('[data-testid="found-key"]')?.textContent ?? "", /discordAll rooms/);
  await click(button("Cancel"));
  await settle();
  assert.match(status("permissions.isolation") ?? "", /look at your access keys first/);
  await click(button("Try again"));
  await settle();
  await click(button("Keep and continue"));
  await settle();
  assert.equal(status("permissions.isolation"), "Saved");
  assert.deepEqual(asked, [undefined, undefined, ["a"]]);
});

test("the isolation switch is off and says why where the machine can't run the sandbox", async () => {
  handle = async (req) =>
    req.url === "/api/isolation"
      ? Response.json({
          supported: false,
          reason: "The wrapper needs bubblewrap, which is Linux only.",
          enabled: false,
          active: false,
          wrapper: null,
          error: null,
        })
      : defaultHandler(req);
  await open("permissions");
  await settle();
  assert.equal(labeled<HTMLInputElement>("Isolate bots from Kinbot's secrets")!.disabled, true);
  assert.match($("[data-isolation]")!.textContent!, /Not available here\. The wrapper needs bubblewrap/);
});

test("the isolation switch can't be turned on without a password, and says where to set one", async () => {
  const sent: unknown[] = [];
  handle = async (req) => {
    if (req.url !== "/api/isolation") return defaultHandler(req);
    if (req.method === "PUT") sent.push(req.body);
    return Response.json({
      supported: true,
      enabled: false,
      active: false,
      wrappers: [],
      error: null,
      passwordSet: false,
    });
  };
  await open("permissions");
  await settle();
  const toggle = labeled<HTMLInputElement>("Isolate bots from Kinbot's secrets")!;
  assert.equal(toggle.disabled, true);
  assert.match(
    $("[data-isolation]")!.textContent!,
    /Needs a Kinbot password first\. Set one in Settings → Remote access → Password/,
  );
  assert.match(row("permissions.isolation").parentElement!.textContent!, /needs a Kinbot password/);
  await click(toggle);
  await settle();
  assert.equal(sent.length, 0, "a disabled switch sends nothing");
});

test("a failed default level shows what it really is with Try again, and Try again saves it", async () => {
  await open("permissions");
  handle = async (req) =>
    req.url === "/api/settings" && req.method === "PUT"
      ? Response.json({ error: "Gateway is restarting" }, { status: 503 })
      : defaultHandler(req);
  await choose("Approvals", "full");
  await settle();
  await click(button("Make it the default"));
  await settle();
  assert.equal(status("permissions.default"), "Couldn't save · Gateway is restarting Try again");
  assert.equal(labeled("Approvals")!.getAttribute("data-value"), "auto", "nothing was saved, so it isn't Full access");
  handle = defaultHandler;
  await click(button("Try again", row("permissions.default")));
  await settle();
  assert.equal(status("permissions.default"), "Saved");
  assert.equal(settings.autoReview, false);
});

test("lowering the default that fails to save still shows Full access, where the bots really are", async () => {
  settings.autoReview = false;
  useApp.setState({ settings: { ...settings } as never });
  await open("permissions");
  handle = async (req) =>
    req.url === "/api/settings" && req.method === "PUT"
      ? Response.json({ error: "Gateway is restarting" }, { status: 503 })
      : defaultHandler(req);
  await choose("Approvals", "auto");
  await settle();
  assert.equal(status("permissions.default"), "Couldn't save · Gateway is restarting Try again");
  assert.equal(labeled("Approvals")!.getAttribute("data-value"), "full");
});

test("two switches flipped in a row are written in that order, and the second keeps the first", async () => {
  await open("beta");
  const held = gate();
  let first = true;
  handle = async (req) => {
    if (req.url === "/api/settings" && req.method === "PUT" && first) {
      first = false;
      await held.promise;
    }
    return defaultHandler(req);
  };
  await click(labeled("Projects board"));
  await click(labeled("Settle Bot threads in T3 Code"));
  assert.deepEqual(
    puts().map((req) => req.body),
    [{ beta: { projects: true } }],
    "the second waits for the first",
  );
  assert.equal(status("beta.projects"), "Saving…");
  assert.equal(status("beta.settleBotThreads"), "Saving…");
  await act(async () => held.open());
  await settle();
  assert.deepEqual(
    puts().map((req) => req.body),
    [{ beta: { projects: true } }, { beta: { projects: true, settleBotThreads: true } }],
  );
  assert.equal(status("beta.projects"), "Saved");
  assert.equal(status("beta.settleBotThreads"), "Saved");
  assert.deepEqual(settings.beta, { projects: true, settleBotThreads: true });
});

test("a failed write doesn't stop the writes behind it", async () => {
  await open("beta");
  let calls = 0;
  handle = async (req) => {
    if (req.url === "/api/settings" && req.method === "PUT" && ++calls === 1)
      return Response.json({ error: "Nope" }, { status: 500 });
    return defaultHandler(req);
  };
  await click(labeled("Projects board"));
  await click(labeled("User profiles"));
  await settle();
  assert.equal(status("beta.projects"), "Couldn't save · Nope");
  assert.equal(status("beta.profiles"), "Saved");
  assert.deepEqual(settings.beta, { projects: false, profiles: true });
});

test("the remote desktop address is checked before it is saved", async () => {
  await open("computer");
  const input = labeled<HTMLInputElement>("Remote desktop address")!;
  input.focus();
  await type(input, "vnc://192.168.0.40:5900");
  await blur(input);
  assert.equal(puts().length, 0, "not saved");
  assert.match(row("computer.desktop").textContent!, /Use an http or https address.*Not saved\./);
  input.focus();
  await type(labeled<HTMLInputElement>("Remote desktop address")!, "https://desk.example.ts.net:6080/vnc.html");
  await blur(labeled("Remote desktop address")!);
  await settle();
  assert.deepEqual(
    puts().map((req) => req.body),
    [{ desktop: { url: "https://desk.example.ts.net:6080/vnc.html", howTo: "" } }],
  );
  assert.equal(status("computer.desktop"), "Saved");
  // The note is saved with the address it belongs to.
  const how = labeled<HTMLTextAreaElement>("How Bots drive the remote desktop")!;
  how.focus();
  await type(how, "Chrome over CDP at 127.0.0.1:9333");
  await blur(how);
  await settle();
  assert.deepEqual(puts().at(-1)!.body, {
    desktop: { url: "https://desk.example.ts.net:6080/vnc.html", howTo: "Chrome over CDP at 127.0.0.1:9333" },
  });
  await click(button("Use Kinbot's browser"));
  await settle();
  assert.deepEqual(puts().at(-1)!.body, { desktop: null });
});

test("a rule is added, kept in order with other saves, and shows its own state", async () => {
  await open("permissions");
  await click(labeled("Add a rule", row("permissions.allow")));
  const area = $("textarea")!;
  await type(area, "Emails to my team");
  await click(button("Add rule"));
  await settle();
  assert.deepEqual(puts().at(-1)!.body, {
    rules: { alwaysAsk: ["Ask before buying"], allowWithoutAsking: ["Emails to my team"] },
  });
  assert.equal(row("permissions.allow").textContent!.includes("Saved"), true);
});

test("the time zone is one list: the computer's own first, then any zone", async () => {
  await open("general");
  assert.equal(labeled<HTMLElement>("Time Zone")!.dataset.value, "");
  assert.match(labeled<HTMLElement>("Time Zone")!.textContent!, /^Automatic \(.+\)$/);
  await choose("Time Zone", "UTC");
  await settle();
  assert.deepEqual(puts().at(-1)!.body, { timezone: "UTC" });
  await choose("Time Zone", "");
  await settle();
  assert.deepEqual(puts().at(-1)!.body, { timezone: "" });
});

test("Appearance saves each pick at once and shows it before the answer", async () => {
  await open("appearance");
  const held = gate();
  handle = async (req) => {
    if (req.method === "PUT") await held.promise;
    return defaultHandler(req);
  };
  await click($("[role=radiogroup][aria-label=Theme] [role=radio]:nth-child(3)"));
  assert.equal(
    $("[role=radiogroup][aria-label=Theme] [role=radio]:nth-child(3)")!.getAttribute("aria-checked"),
    "true",
    "shown while it saves",
  );
  assert.equal(status("appearance.theme"), "Saving…");
  await act(async () => held.open());
  await settle();
  assert.deepEqual(puts().at(-1)!.body, { theme: "light" });
  assert.equal(status("appearance.theme"), "Saved");
});

test("an API key saves only on Save or Enter, never on blur, and is never shown again", async () => {
  await open("general");
  const input = labeled<HTMLInputElement>("OpenAI API key")!;
  input.focus();
  await type(input, "sk-secret");
  await blur(input);
  await settle();
  assert.equal(cloudWrites().length, 0, "clicking elsewhere sends nothing");
  assert.equal(input.value, "sk-secret", "what was typed stays until Save");

  await click(button("Save", row("general.cloud-key")));
  await settle();
  assert.equal(cloudWrites().length, 1, "Save sends it once");
  assert.deepEqual(cloudWrites()[0].body, { apiKey: { provider: "openai", value: "sk-secret" }, provider: "openai" });
  const stored = labeled<HTMLInputElement>("OpenAI API key")!;
  assert.equal(stored.value, "", "the typed key is gone once saved");
  assert.equal(stored.placeholder, "Stored");
  assert.ok(!row("general.cloud-key").outerHTML.includes("sk-secret"), "the key is nowhere on the page");

  await type(stored, "sk-other");
  await press(stored, "Enter");
  await settle();
  assert.equal(cloudWrites().length, 2, "Enter saves too");
});

test("an API key saved by Try again after a failure is cleared like one saved first time", async () => {
  await open("general");
  let writes = 0;
  handle = async (req) => {
    if (req.url === "/api/voice/cloud" && req.method !== "GET" && ++writes === 1)
      return Response.json({ error: "Nope" }, { status: 500 });
    return defaultHandler(req);
  };
  const input = labeled<HTMLInputElement>("OpenAI API key")!;
  await type(input, "sk-secret");
  await click(button("Save", row("general.cloud-key")));
  await settle();
  assert.match(row("general.cloud-key").textContent!, /Couldn't save/);
  await click(button("Try again", row("general.cloud-key")));
  await settle();
  const stored = labeled<HTMLInputElement>("OpenAI API key")!;
  assert.equal(stored.value, "", "the typed key is gone once Try again saved it");
  assert.ok(!row("general.cloud-key").outerHTML.includes("sk-secret"));
});

// ---------- a phone ----------

test("on a phone Settings is a list of sections first, then the one you pick, with Back", async () => {
  useApp.setState({ bots: { atlas: bot("atlas", { primary: true, accessLevel: "full-access" }), dev: bot("dev") } });
  let backs = 0;
  await open(null, true, () => backs++);
  assert.equal($("h1")!.textContent, "Settings");
  assert.deepEqual(
    $$("section[aria-label] > h3").map((heading) => heading.textContent),
    ["You", "Bots", "Access", "System"],
  );
  assert.equal($$("[data-section]").length, 24);
  assert.doesNotMatch($("[data-section=appearance]")!.textContent!, /AMOLED/, "the board shows no value on Appearance");
  assert.match($("[data-section=permissions]")!.textContent!, /1 full access/);
  assert.ok(!row("account.name"), "the list shows no settings");

  await click($("[data-section=vault]"));
  assert.equal(useApp.getState().settingsSection, "vault");
  assert.equal($("h1")!.textContent, "Vault");
  assert.ok(row("vault.items"));
  assert.equal($$("[data-section]").length, 0, "the detail is a page of its own");
  assert.ok(!labeled("Search settings"));
  await click(labeled("Back"));
  assert.equal(backs, 1, "Back is the page's history step");
});

test("on a phone a search narrows the list and carries its highlights into the section", async () => {
  await open(null, true);
  await type(labeled<HTMLInputElement>("Search settings")!, "time zone");
  assert.deepEqual(
    $$("[data-section]").map((b) => b.dataset.section),
    ["general"],
  );
  await click($("[data-section=general]"));
  assert.equal(row("general.timezone").dataset.match, "true");
  await act(async () => useApp.setState({ settingsSection: null }));
  await settle();
  assert.equal(labeled<HTMLInputElement>("Search settings")!.value, "time zone");
});

test("on a phone a search lists the settings it found, each with its section, and says so when it finds none", async () => {
  await open(null, true);
  await type(labeled<HTMLInputElement>("Search settings")!, "time zone");
  const found = $("[data-result='general.timezone']")!;
  assert.match(found.textContent!, /Time zone.*General/);
  await click(found);
  assert.equal(row("general.timezone").dataset.match, "true", "and it leads there");
  await act(async () => useApp.setState({ settingsSection: null }));
  await settle();
  await type(labeled<HTMLInputElement>("Search settings")!, "zzzz");
  assert.match($(".kf-empty")!.textContent!, /zzzz/);
});

// ---------- nothing the modal had is lost ----------

/** The controls of what is on screen, by the name a person or a screen reader gives them. */
function controls(scope: ParentNode, skip: (el: HTMLElement) => boolean = () => false): Set<string> {
  const names = new Set<string>();
  for (const el of $$("button, input, select, textarea, [role=switch], [role=radio]", scope)) {
    const name =
      el.getAttribute("aria-label") ??
      (el.tagName === "BUTTON" ? el.textContent!.replace(/\s+/g, " ").trim() : (el.getAttribute("placeholder") ?? ""));
    if (name && !skip(el)) names.add(name);
  }
  return names;
}

/** What the modal had that the page names differently or no longer has, and why. Everything else is on the page as it was. */
const CHANGED: Record<string, string> = {
  Close: "the page has no close button",
  "Transcribe on Kinbot's computer":
    "Voice's \"On this computer\", with T3's local speech models (board 40 · Dictation)",
  Back: "the page's Back is the history step",
  "Export logins (CSV)": "the page offers the exports once the vault has something saved",
  "Export contact info (CSV)": "the page offers the exports once the vault has something saved",
  Timezone: "General's time zone select is Time Zone; its first choice is the automatic one",
  "Set Time Zone Automatically": "it is the first choice of the Time Zone list",
  Save: "the remote desktop address and note save by themselves, like every other field",
  Skills: "a row of Bots whose name also says what Skills are",
  "Connect appsSearch plugins": "Connect apps is a row of Computer, and its name also says what it is",
  "Make a Bot from a projectPick one of this computer's projects. The Bot works in its folder, and git never sees its files.":
    "the Bots header has From a project",
  "Turn back into a plain project": "it is in the bot's … menu on Bots",
  "Follow System": "the theme tile is called System",
  Kinbot: "the gallery's cards say the name, then what kind of preset it is",
  Midnight: "the gallery's cards say the name, then what kind of preset it is",
  T3: "the gallery's cards say the name, then what kind of preset it is",
  "T3 Chat": "the gallery's cards say the name, then what kind of preset it is",
  Grove: "the gallery's cards say the name, then what kind of preset it is",
  Ocean: "the gallery's cards say the name, then what kind of preset it is",
  Ember: "the gallery's cards say the name, then what kind of preset it is",
  Iris: "the gallery's cards say the name, then what kind of preset it is",
  "Square corners": "Corners (Sharp, Soft, Round) is kept for every device",
  "Dark onlyAMOLED": "the colour chips say the name first, then Dark only",
  "Dark onlyGraphite": "the colour chips say the name first, then Dark only",
  Black: "Accent's choices are Bot colour and Neutral",
  "Bot color": "Accent's choices are Bot colour and Neutral",
  "Add Rule": "a rule list ends with + Add a rule",
  All0: "the Vault shows Logins and Contact info as two lists, not tabs with counts",
  Logins0: "the Vault shows Logins and Contact info as two lists, not tabs with counts",
  Payments0: "the Vault shows Logins and Contact info as two lists, not tabs with counts",
  "Contact info0": "the Vault shows Logins and Contact info as two lists, not tabs with counts",
  "New item": "the Vault's button is Add item",
};

/** The modal's overview is a list of links to panes, which the side navigation replaces; these three are actions. */
const OVERVIEW_ACTIONS = new Set(["Skills", "Connect appsSearch plugins", "Sign Out"]);
const isOverviewLink = (el: HTMLElement) =>
  el.classList.contains("settings-home-row") && !OVERVIEW_ACTIONS.has(el.textContent!.replace(/\s+/g, " ").trim());

test("every control the modal had is on the page, under the same name", async () => {
  const old = new Set<string>();
  const panes = [
    "general",
    "bots",
    "appearance",
    "computer",
    "machines",
    "mcp",
    "permissions",
    "notifications",
    "vault",
    "access",
    "updates",
    "beta",
    "usage-stats",
    "usage",
    "models",
    "account",
    "timezone",
  ];
  for (const pane of panes) {
    useApp.setState({ settingsPane: pane, dialog: "settings" });
    await act(async () => root.render(h(SettingsDialog)));
    await settle();
    for (const name of controls($(".settings-content") ?? document)) old.add(name);
  }
  useApp.setState({ settingsPane: "overview", dialog: "settings" });
  await act(async () => root.render(h(SettingsDialog)));
  await settle();
  for (const name of controls($(".settings-content") ?? document, isOverviewLink)) old.add(name);
  await act(async () => root.render(null));
  assert.ok(old.size > 40, `the modal's controls were read (${old.size})`);

  const now = new Set<string>();
  for (const section of SECTIONS) {
    await act(async () => root.render(null));
    await open(section.id);
    for (const name of controls(document)) now.add(name);
  }
  const lost = [...old].filter((name) => !now.has(name) && !(name in CHANGED));
  assert.deepEqual(lost, [], "controls of the modal that the page doesn't have");
});

// ---------- round 6b: the nav's open section, the content column, "Saved" fading, the offline banner ----------

test("the open section is the one filled pill in the nav, and it moves with the pick", async () => {
  await open("appearance");
  const nav = $("nav[aria-label='Settings sections']")!;
  const items = $$("button[data-section]", nav);
  assert.ok(
    items.every((item) => item.classList.contains("kin-nav-item")),
    "every item wears the nav's look",
  );
  assert.deepEqual(
    items.filter((item) => item.getAttribute("aria-current") === "page").map((item) => item.dataset.section),
    ["appearance"],
    "exactly one is open",
  );
  const quiet = $("[data-section=general]", nav)!;
  assert.ok(quiet.className.includes("hover:bg-hover"), "the others tint on hover");
  assert.ok(!$("[data-section=appearance]", nav)!.className.includes("hover:bg-hover"), "the open one keeps its fill");
  await click($("[data-section=models]", nav));
  assert.equal($("[aria-current=page]", nav)!.getAttribute("data-section"), "models");
  assert.ok(!$("[data-section=appearance]", nav)!.hasAttribute("aria-current"), "and the old one lets go");
});

test("on a wide screen the content is one 720 px block centred beside the nav, and a section arrives with a fade", async () => {
  await open("general");
  const block = $("h1")!.closest(".kf-enter")!.parentElement!;
  assert.ok(block.className.includes("max-w-[880px]") && block.className.includes("px-10"), "880 less 2 x 40 is 800");
  assert.ok(block.className.includes("mx-auto"), "centred, not pushed to a side");
  const before = $("h1")!.closest(".kf-enter");
  await click($("[data-section=appearance]"));
  assert.ok(before !== $("h1")!.closest(".kf-enter"), "the new section is a new element: it enters again");
});

test("Saved arrives, stays a moment, then fades out before it goes", async () => {
  await open("account");
  const input = labeled<HTMLInputElement>("Your name")!;
  input.focus();
  await type(input, "Ana");
  await blur(input);
  await settle();
  const saved = row("account.name").querySelector("[role=status]")!;
  assert.equal(saved.textContent!.replace(/\s+/g, " ").trim(), "Saved");
  assert.ok(saved.classList.contains("kin-swap"), "it arrives with the small rise");
  assert.ok(saved.querySelector(".kin-count"), "and the check pops");
  assert.ok(!saved.hasAttribute("data-leaving"));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 2_560)));
  const leaving = row("account.name").querySelector("[role=status]");
  assert.ok(leaving?.hasAttribute("data-leaving"), "when its time is up it fades instead of vanishing");
  await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));
  assert.ok(!row("account.name").querySelector("[role=status]"), "and then it is gone");
});

test("the offline banner carries its icon", async () => {
  useApp.setState({ settings, connection: "closed" });
  await render();
  const banner = $("[role=status]:not([data-search-summary])")!;
  assert.match(banner.textContent!, /Offline \u00b7 settings are read-only/);
  assert.ok(banner.querySelector("svg[data-icon=wifi-off]"), "a struck-through wifi mark");
});

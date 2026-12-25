// The Settings sections that replaced Kinbot's panes (issue #92, front 4), each mounted in happy-dom with the
// gateway answered by the test. What these prove is that nothing the old panel did was lost: the toggles save, the
// buttons call the gateway, the lists still list. Appearance, Notifications, Bots, Permissions' rules, Remote access,
// Computer, Vault, Machines, Updates and Usage stats; then the loading skeletons and the one-sentence-once rule.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("settings-sections", (path) =>
  [
    `export { AppearanceSection } from ${path("components/kinbot/SettingsAppearance.tsx")};`,
    `export { GeneralSection } from ${path("components/kinbot/SettingsYou.tsx")};`,
    `export { NotificationsSection } from ${path("components/kinbot/SettingsNotifications.tsx")};`,
    `export { BotsSection } from ${path("components/kinbot/SettingsBotsPage.tsx")};`,
    `export { PermissionsSection } from ${path("components/kinbot/SettingsBots.tsx")};`,
    `export { RemoteAccessSection } from ${path("components/kinbot/SettingsRemote.tsx")};`,
    `export { ComputerSection } from ${path("components/kinbot/SettingsAccess.tsx")};`,
    `export { VaultSection } from ${path("components/kinbot/SettingsVault.tsx")};`,
    `export { MachinesSection } from ${path("components/kinbot/SettingsMachines.tsx")};`,
    `export { UpdatesSection, UsageStatsSection } from ${path("components/kinbot/SettingsSystem.tsx")};`,
    `export { SettingsPage } from ${path("components/kinbot/SettingsPage.tsx")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h, mount, unmount, click, typeInto, buttonNamed, act, flush } = env;
const m = env.mod as any;
// The page reads which profile it is on from the address.
Object.defineProperty(globalThis, "location", { configurable: true, value: env.window.location });
after(() => env.close());

type Call = { method: string; url: string; body?: any };
let calls: Call[];
let routes: Record<string, (call: Call) => unknown>;
let settings: Record<string, unknown>;

const BASE_SETTINGS = {
  userName: "Person",
  theme: "dark",
  palette: "kinbot",
  accent: "bot",
  timezone: "",
  autoReview: true,
  chatPermissions: true,
  rules: { alwaysAsk: ["Ask before buying"], allowWithoutAsking: [] },
  sections: ["Work", "Home"],
  defaultModel: null,
  beta: { projects: false },
  desktop: null,
};
const bot = (slug: string, extra: Record<string, unknown> = {}) => ({
  slug,
  name: slug[0].toUpperCase() + slug.slice(1),
  label: "Helper",
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  color: "#4f9cf9",
  shape: "ball",
  createdAt: "2026-01-01T00:00:00Z",
  workspaceRoot: `/example/bots/${slug}`,
  section: null,
  ...extra,
});

beforeEach(() => {
  calls = [];
  settings = structuredClone(BASE_SETTINGS);
  routes = {
    "PUT /api/settings": (call) => (settings = { ...settings, ...call.body }),
    "GET /api/settings": () => settings,
    "GET /api/vault": () => ({ items: [] }),
    "GET /api/machines?fresh=1": () => ({ machines: [], linksSupported: true }),
    "GET /api/cluster/status": () => ({ enabled: false, peers: [] }),
  };
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      method: init.method ?? "GET",
      url,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const route = routes[`${call.method} ${url}`];
    if (!route) return Response.json({ error: `Not part of this test: ${call.method} ${url}` }, { status: 503 });
    const answer = route(call);
    return answer instanceof Response ? answer : Response.json(answer);
  }) as typeof fetch;
  m.useApp.setState({
    settings,
    settingsSection: null,
    page: "settings",
    dialog: null,
    connection: "open",
    bots: { atlas: bot("atlas", { primary: true }), dev: bot("dev", { section: "Work" }), casa: bot("casa") },
    rooms: {},
    projects: {},
    threads: {},
    machines: null,
    vault: null,
    botsRoot: "/example/bots",
  });
});
afterEach(() => unmount());

const settle = async () => {
  for (let round = 0; round < 4; round++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
};
const $ = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = document) =>
  scope.querySelector<T>(selector);
const $$ = (selector: string, scope: ParentNode = document) => [...scope.querySelectorAll<HTMLElement>(selector)];
const labeled = (label: string, scope: ParentNode = document) => $(`[aria-label="${label}"]`, scope);
const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const puts = () => calls.filter((call) => call.method === "PUT" && call.url === "/api/settings").map((c) => c.body);
const sent = (method: string, url: string) => calls.filter((call) => call.method === method && call.url === url);
const fire = (el: HTMLElement, type: string) =>
  act(async () => void el.dispatchEvent(new env.window.Event(type, { bubbles: true, cancelable: true })));
const cloud = () => $<HTMLElement>("[role=switch][aria-label='Cloudflare link']")!;
const choose = async (label: string, value: string) => {
  await click(labeled(label));
  await click($(`[role="option"][data-value="${value}"]`));
  await settle();
};
/** A section as the page draws it: reading the settings from the store, so a save shows through. */
function Live({ name, ...props }: { name: string }) {
  return h(m[name], { settings: m.useApp((state: { settings: unknown }) => state.settings), ...props });
}
const section = async (name: string, props: Record<string, unknown> = {}) => {
  await mount(h(Live, { name, ...props }));
  await settle();
};
const radio = (group: string, name: string) =>
  $$(`[role=radiogroup][aria-label="${group}"] [role=radio]`).find((el) => el.textContent!.trim().startsWith(name));

// ---------- Appearance ----------

test("Appearance: every pick saves at once, and the page is the board's groups", async () => {
  await section("AppearanceSection");
  assert.deepEqual(
    $$("section[aria-label]").map((group) => group.getAttribute("aria-label")),
    ["Theme", "Text size", "Themes", "Details", "This device"],
  );
  assert.deepEqual(
    $$("[role=radiogroup][aria-label=Theme] [role=radio]").map((el) => el.textContent!.trim()),
    ["System", "Dark", "Light"],
    "the board's order",
  );
  await click(radio("Theme", "Light"));
  await settle();
  await click(radio("Themes", "Ember"));
  await settle();
  await click(radio("Accent", "Neutral"));
  await settle();
  assert.deepEqual(puts(), [{ theme: "light" }, { palette: "ember", themeId: "" }, { accent: "black" }]);
  assert.equal(radio("Theme", "Light")!.getAttribute("aria-checked"), "true");
});

test("Appearance: Corners and Font are kept on the gateway, for every device; Text size stays on this one", async () => {
  await section("AppearanceSection");
  await click(radio("Text size", "L"));
  await settle();
  assert.equal(localStorage.getItem("kinbot.textSize"), "l", "the size is this device's choice");
  assert.equal(radio("Text size", "L")!.getAttribute("aria-checked"), "true");
  assert.ok($('[data-setting="appearance.size"]'), "the row is on the page, not behind Details");
  await click(radio("Corners", "Round"));
  await settle();
  await click(radio("Font", "Inter"));
  await settle();
  assert.deepEqual(puts(), [{ corners: "round" }, { font: "inter" }], "Text size never reaches the gateway");
  assert.deepEqual(
    $$("[role=radiogroup][aria-label=Corners] [role=radio]").map((el) => el.textContent!.trim()),
    ["Sharp", "Soft", "Round"],
  );
});

test("Appearance: the sidebar is this device's, and doesn't touch the gateway", async () => {
  m.useApp.setState({ sidebarCompact: true });
  await section("AppearanceSection");
  await click(radio("Sidebar", "Expanded"));
  assert.equal(m.useApp.getState().sidebarCompact, false);
  assert.equal($("[role=switch][aria-label='Square corners']"), null, "square corners is Corners › Sharp now");
  assert.deepEqual(puts(), [], "nothing was sent: it is only on this browser");
});

// ---------- Notifications ----------

const globals = globalThis as Record<string, unknown>;
const define = (key: string, value: unknown) =>
  Object.defineProperty(globals, key, { value, configurable: true, writable: true });
const ENDPOINT = "https://push.example/device-1";
function PushManagerStub() {}

/** A browser at `permission`; `devices` is how many the gateway says it holds. */
function browser(permission: "default" | "granted" | "denied", { registered = false, devices = 0 } = {}) {
  let subscription: { endpoint: string } | null =
    permission === "granted" && registered ? { endpoint: ENDPOINT } : null;
  const Notification = {
    permission,
    async requestPermission() {
      Notification.permission = "granted";
      return "granted";
    },
  };
  define("Notification", Notification);
  define("PushManager", PushManagerStub);
  const registration = {
    pushManager: {
      async getSubscription() {
        return subscription;
      },
      async subscribe() {
        subscription = { endpoint: ENDPOINT };
        return { ...subscription, toJSON: () => ({ endpoint: ENDPOINT, keys: {} }) };
      },
    },
  };
  Object.defineProperty(env.window.navigator, "serviceWorker", {
    configurable: true,
    value: { ready: Promise.resolve(registration), getRegistration: async () => registration },
  });
  define("window", Object.assign(env.window, { PushManager: PushManagerStub }));
  define("isSecureContext", true);
  routes["GET /api/push/key"] = () => ({
    publicKey: "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U",
  });
  routes["POST /api/push/subscribe"] = () => ({ ok: true, subscriptions: 1 });
  routes["POST /api/push/unsubscribe"] = () => {
    subscription = null;
    return { ok: true };
  };
  routes["POST /api/push/test"] = () => ({ sent: 1, removed: 0, watching: 0, registered: true });
  const query = async (call: Call) => ({
    devices: subscription ? Math.max(devices, 1) : devices,
    registered: !!subscription,
    call,
  });
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) =>
    url.startsWith("/api/push?") || url === "/api/push"
      ? Response.json(await query({ method: "GET", url }))
      : original(url, init)) as typeof fetch;
}
const pushSwitch = () => $<HTMLElement>("[role=switch][aria-label='Push notifications on this device']")!;

test("Notifications: the switch turns push on for this device and registers it", async () => {
  browser("default");
  await section("NotificationsSection");
  assert.equal(pushSwitch().getAttribute("aria-checked"), "false");
  assert.ok(!buttonNamed("Send a test"), "nothing to test before it is on");
  await click(pushSwitch());
  await settle();
  assert.equal(sent("POST", "/api/push/subscribe").length, 1, "this device is registered");
  assert.equal(pushSwitch().getAttribute("aria-checked"), "true");
  assert.ok(buttonNamed("Send a test"), "and now it can be tested");
});

test("Notifications: Send a test asks for this device only; the switch turns it off; the others are counted", async () => {
  browser("granted", { registered: true, devices: 3 });
  await section("NotificationsSection");
  assert.match(text(), /2 other devices/);
  await click(buttonNamed("Send a test"));
  await settle();
  assert.deepEqual(sent("POST", "/api/push/test")[0].body, { endpoint: ENDPOINT });
  assert.match(text(), /Test sent/);
  await click(pushSwitch());
  await settle();
  assert.equal(sent("POST", "/api/push/unsubscribe").length, 1);
  assert.equal(pushSwitch().getAttribute("aria-checked"), "false");
});

test("Notifications: a blocked browser gets the board's banner and a re-check, and the switch can't be pressed", async () => {
  browser("denied");
  await section("NotificationsSection");
  assert.match(text(), /Notifications are blocked in this browser/);
  assert.match(text(), /lock icon/);
  assert.ok(buttonNamed("Check again"));
  assert.equal(pushSwitch().hasAttribute("disabled"), true);
});

test("Notifications: quiet hours, the choice per kind and a bot's switch save the owner's rules (#289)", async () => {
  browser("granted", { registered: true });
  const saved: unknown[] = [];
  routes["PUT /api/bots/casa"] = (call) => (saved.push(call.body), { ...bot("casa"), ...call.body });
  routes["GET /api/bots"] = () => ({
    bots: [bot("atlas", { primary: true }), bot("dev", { section: "Work" }), bot("casa", { notifications: false })],
  });
  await section("NotificationsSection");
  assert.deepEqual(
    $$("section[aria-label]").map((group) => group.getAttribute("aria-label")),
    ["On this device", "Quiet hours", "What notifies", "Per bot"],
  );
  assert.match(text(), /Off · everything rings when it arrives/);
  assert.equal($("[aria-label='Quiet from']"), null, "the window shows once it is on");
  await click($<HTMLElement>("[role=switch][aria-label='Silence at night']")!);
  await settle();
  assert.equal(puts().at(-1)?.notify.quiet.on, true);
  assert.ok($("[aria-label='Quiet from']"), "the hours");
  await click(radio("Which nights", "Weekdays")!);
  await settle();
  assert.equal(puts().at(-1)?.notify.quiet.days, "weekdays");
  assert.equal(puts().at(-1)?.notify.quiet.on, true, "a later change keeps the earlier one");
  assert.match($("[data-kind=request]")!.textContent!, /Always rings/, "requests can't be turned off");
  await click(radio("How Bots talking notifies", "Rings")!);
  await settle();
  assert.equal(puts().at(-1)?.notify.kinds.botTalk, "sound");
  assert.match(text(), /Silencing never hides anything/);
  await click($<HTMLElement>("[role=switch][aria-label='Notifications from Casa']")!);
  await settle();
  assert.deepEqual(saved, [{ notifications: false }]);
  assert.match($("[data-bot=casa]")!.textContent!, /Muted · its requests still wait in Needs you/);
  assert.ok(buttonNamed("Notify again"));
});

// ---------- Bots ----------

test("Bots: the actions on top open the dialogs, and the bots are in their sections", async () => {
  await section("BotsSection");
  assert.deepEqual(
    $$("[data-section-drop]").map((drop) => drop.closest("section")!.getAttribute("aria-label")),
    ["Lead", "Work", "Home", "No section"],
  );
  assert.ok($("[data-bot=dev]", $("[data-section-drop='s:Work']")!), "Dev is in Work");
  assert.match($("[data-bot=dev]")!.textContent!, /Helper · 0 chats/);
  await click(buttonNamed("New bot"));
  assert.equal(m.useApp.getState().dialog, "new-bot");
  await click(buttonNamed("From a project"));
  assert.equal(m.useApp.getState().dialog, "adopt-project");
  assert.ok(buttonNamed("Import Bot…") && buttonNamed("Skills"), "import and skills are still here");
});

test("Bots: a bot's … moves it to a section, and a section can be added, moved and deleted", async () => {
  routes["PUT /api/bots/dev"] = () => ({});
  routes["PUT /api/bots/casa"] = () => ({});
  routes["GET /api/bots"] = () => ({
    bots: [bot("atlas", { primary: true }), bot("dev", { section: "Home" }), bot("casa")],
  });
  await section("BotsSection");
  await click(labeled("Dev options"));
  await click($$("[role^=menuitem]").find((item) => item.textContent === "Move to Home"));
  await settle();
  assert.deepEqual(sent("PUT", "/api/bots/dev")[0].body, { section: "Home", pinned: false });

  await click(buttonNamed("New section"));
  await env.typeInto(labeled("Section name"), "Archive");
  await click(buttonNamed("Add section"));
  await settle();
  assert.deepEqual(puts().at(-1), { sections: ["Work", "Home", "Archive"] });

  await click(labeled("Home section options"));
  await click([...document.querySelectorAll("[role=menuitem]")].find((el) => el.textContent === "Move up")!);
  await settle();
  assert.deepEqual(puts().at(-1), { sections: ["Home", "Work", "Archive"] });

  await click(labeled("Work section options"));
  await click([...document.querySelectorAll("[role=menuitem]")].find((el) => el.textContent === "Delete section")!);
  assert.ok($("[role=group][aria-label='Delete Work?']"), "it asks in place");
  await click(buttonNamed("Delete section"));
  await settle();
  await settle();
  assert.ok(
    puts().some((body) => Array.isArray(body.sections) && !(body.sections as string[]).includes("Work")),
    "Work leaves the saved sections",
  );
});

test("Bots: a bot dragged onto another section moves there", async () => {
  routes["PUT /api/bots/casa"] = () => ({});
  routes["GET /api/bots"] = () => ({
    bots: [bot("atlas", { primary: true }), bot("dev", { section: "Work" }), bot("casa", { section: "Home" })],
  });
  await section("BotsSection");
  const dragged = $<HTMLElement>("[data-bot=casa]")!;
  const target = $<HTMLElement>("[data-section-drop='s:Home']")!;
  await fire(dragged, "dragstart");
  await fire(target, "dragover");
  await fire(target, "drop");
  await settle();
  assert.deepEqual(sent("PUT", "/api/bots/casa")[0].body, { section: "Home", pinned: false });
});

test("Bots: archived bots wait in one row, with Restore", async () => {
  m.useApp.setState({
    projects: { "p-casa": { id: "p-casa", archivedAt: "2026-02-01T00:00:00Z" } },
  });
  await section("BotsSection");
  assert.ok(!$("[data-section-drop] [data-bot=casa]"), "an archived bot is not in a section");
  await click(buttonNamed("Archived bots · 1"));
  assert.ok(buttonNamed("Restore"), "and it can come back");
});

// ---------- Permissions: the rules ----------

test("Permissions: a rule is added, edited and deleted, and each is one write", async () => {
  await section("PermissionsSection");
  await click(labeled("Add a rule", $("[data-setting='permissions.allow']")!));
  await typeInto($("textarea"), "Emails to my team");
  await click(buttonNamed("Add rule"));
  await settle();
  assert.deepEqual(puts().at(-1), {
    rules: { alwaysAsk: ["Ask before buying"], allowWithoutAsking: ["Emails to my team"] },
  });

  await click(labeled("Edit rule", $("[data-setting='permissions.always-ask']")!));
  await typeInto($("textarea"), "Ask before buying anything");
  await click(buttonNamed("Save"));
  await settle();
  assert.deepEqual(puts().at(-1)!.rules, {
    alwaysAsk: ["Ask before buying anything"],
    allowWithoutAsking: ["Emails to my team"],
  });

  await click(labeled("Delete rule", $("[data-setting='permissions.always-ask']")!));
  await settle();
  assert.deepEqual(puts().at(-1)!.rules, { alwaysAsk: [], allowWithoutAsking: ["Emails to my team"] });
});

test("Permissions: Escape closes the editor and writes nothing", async () => {
  await section("PermissionsSection");
  await click(labeled("Add a rule", $("[data-setting='permissions.allow']")!));
  assert.ok($("textarea"));
  await act(async () => {
    $("textarea")!.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
  });
  assert.ok(!$("textarea"), "closed");
  assert.deepEqual(puts(), []);
});

test("Permissions on a phone: a list of bots with their level, and one tap to change it", async () => {
  m.useApp.setState({
    bots: {
      atlas: bot("atlas", { primary: true, accessLevel: "full-access" }),
      dev: bot("dev", { accessLevel: "ask-first" }),
    },
  });
  await section("PermissionsSection", { narrow: true });
  const rows = $$("button[data-bot]");
  assert.deepEqual(
    rows.map((row) => row.textContent),
    ["AtlasFull access", "DevAsk first"],
  );
  assert.ok(!$('[role=radiogroup][aria-label$="\'s access"]'), "the levels are one tap away, not stacked on the list");
  await click(rows[1]);
  assert.ok(buttonNamed("Permissions"), "with a way back");
  assert.ok($('[role=radiogroup][aria-label="Dev\'s access"]'), "Dev's levels");
  await click(buttonNamed("Permissions"));
  assert.equal($$("button[data-bot]").length, 2);
});

// ---------- Remote access ----------

const access = (extra: Record<string, unknown> = {}) => ({
  password: { set: false, fromEnv: false },
  tailscale: {
    installed: true,
    running: true,
    https: true,
    login: "me@example.com",
    authUrl: null,
    enabled: false,
    fromEnv: false,
    users: [],
  },
  tunnel: { enabled: false, url: null, error: null, available: true },
  cloudflareAccess: null,
  landingOnly: false,
  ...extra,
});

test("Remote access: Tailscale's switch turns the private link on and shows its address, copy and QR", async () => {
  let state: any = access();
  routes["GET /api/access"] = () => state;
  routes["POST /api/access/tailscale"] = (call) => {
    state = access({
      tailscale: {
        ...state.tailscale,
        enabled: call.body.on,
        url: call.body.on ? "https://pc.tail1.ts.net" : undefined,
        users: ["me"],
      },
    });
    return state;
  };
  await section("RemoteAccessSection");
  assert.deepEqual(
    $$("section[aria-label]").map((card) => card.getAttribute("aria-label")),
    ["Tailscale", "Cloudflare link", "Your own domain"],
    "the board's cards, in its order",
  );
  await click($("[role=switch][aria-label=Tailscale]"));
  await settle();
  assert.deepEqual(sent("POST", "/api/access/tailscale")[0].body, { on: true });
  assert.match(text(), /https:\/\/pc\.tail1\.ts\.net/);
  assert.ok(buttonNamed("Copy"), "Copy sits beside the address");
  assert.ok(!$("[role=img]"), "the QR is behind its button");
  await click(labeled("Show QR code"));
  assert.ok($("[role=img][aria-label*='pc.tail1.ts.net']"), "and shows");
  await click($("[role=switch][aria-label=Tailscale]"));
  await settle();
  assert.deepEqual(sent("POST", "/api/access/tailscale")[1].body, { on: false });
});

test("Remote access: the Cloudflare link needs a password first, then turns on, and warns", async () => {
  let state: any = access();
  routes["GET /api/access"] = () => state;
  routes["PUT /api/access/password"] = () => (state = access({ password: { set: true, fromEnv: false } }));
  routes["POST /api/access/tunnel"] = (call) =>
    (state = access({
      password: { set: true, fromEnv: false },
      tunnel: {
        enabled: call.body.on,
        url: call.body.on ? "https://x.trycloudflare.com" : null,
        error: null,
        available: true,
      },
    }));
  await section("RemoteAccessSection");
  assert.equal(cloud().hasAttribute("disabled"), true, "no password, no public link");
  await typeInto(labeled("Password"), "correct horse");
  await click(buttonNamed("Save"));
  await settle();
  assert.deepEqual(sent("PUT", "/api/access/password")[0].body, { password: "correct horse" });
  assert.match(text(), /Password set/);
  assert.equal(cloud().hasAttribute("disabled"), false);
  await click(cloud());
  await settle();
  assert.deepEqual(sent("POST", "/api/access/tunnel")[0].body, { on: true });
  assert.match(text(), /https:\/\/x\.trycloudflare\.com/);
  assert.match(text(), /Anyone with the Cloudflare link and password can use your bots/);
  await click(cloud());
  await settle();
  assert.deepEqual(sent("POST", "/api/access/tunnel")[1].body, { on: false });
  assert.doesNotMatch(text(), /Anyone with the Cloudflare link and password/);
});

test("Remote access: a Tailscale that won't let Kinbot share shows the command on its card, and tries again", async () => {
  const command = "sudo tailscale set --operator=ana";
  let allowed = false;
  let state: any = access();
  routes["GET /api/access"] = () => state;
  routes["POST /api/access/tailscale"] = () =>
    allowed
      ? (state = access({
          tailscale: { ...state.tailscale, enabled: true, url: "https://pc.tail1.ts.net", users: ["me"] },
        }))
      : Response.json({ error: "Access denied", code: "needs-operator", command }, { status: 409 });
  const copied: string[] = [];
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (value: string) => void copied.push(value) },
  });
  await section("RemoteAccessSection");
  await click($("[role=switch][aria-label=Tailscale]"));
  await settle();
  const card = $("section[aria-label=Tailscale]")!;
  assert.match(card.textContent!, /Run this command once in a terminal/);
  assert.equal($("code", card)?.textContent, command);
  assert.equal($$("[role=alert]").length, 1, "one notice, and it's on the card");
  assert.ok(!text().includes("Access denied"), "not Tailscale's words");
  await click(labeled("Copy command", card));
  assert.deepEqual(copied, [command]);
  allowed = true;
  await click(buttonNamed("Try again", card));
  await settle();
  assert.equal(sent("POST", "/api/access/tailscale").length, 2);
  assert.ok(!$("code", card), "the step is gone");
  assert.match(card.textContent!, /pc\.tail1\.ts\.net/);
});

test("Remote access: any other failure stays in its own words, on the card it happened on", async () => {
  routes["GET /api/access"] = () => access({ password: { set: true, fromEnv: false } });
  routes["POST /api/access/tailscale"] = () => Response.json({ error: "Port 443 is busy" }, { status: 502 });
  routes["POST /api/access/tunnel"] = () => Response.json({ error: "cloudflared exited" }, { status: 502 });
  await section("RemoteAccessSection");
  const card = (name: string) => $(`section[aria-label="${name}"]`)!;
  await click($("[role=switch][aria-label=Tailscale]"));
  await settle();
  assert.equal($("[role=alert]", card("Tailscale"))?.textContent, "Port 443 is busy");
  await click(cloud());
  await settle();
  assert.equal($("[role=alert]", card("Cloudflare link"))?.textContent, "cloudflared exited");
  assert.equal($$("[role=alert]").length, 1);
});

test("Remote access: what stops Tailscale is said, with the link to fix it; your own domain points at the guide", async () => {
  routes["GET /api/access"] = () =>
    access({ tailscale: { installed: false, authUrl: null, enabled: false, fromEnv: false, users: [] } });
  await section("RemoteAccessSection");
  assert.match(text(), /Tailscale isn't installed on this machine/);
  assert.equal($<HTMLAnchorElement>("a[href='https://tailscale.com/download']")?.textContent, "Get Tailscale");
  assert.match($<HTMLAnchorElement>("a[href*='cloudflare-access.md']")!.href, /docs\/cloudflare-access\.md$/);
});

test("Remote access: a gateway that doesn't answer says so and can be asked again", async () => {
  let up = false;
  routes["GET /api/access"] = () =>
    up ? access() : Response.json({ error: "Gateway is restarting" }, { status: 503 });
  await section("RemoteAccessSection");
  assert.match(text(), /Gateway is restarting/);
  up = true;
  await click(buttonNamed("Try again"));
  await settle();
  assert.ok($("[role=switch][aria-label=Tailscale]"), "now the cards");
});

test("Remote access: while the gateway answers, the cards are shimmer, not a blank", async () => {
  routes["GET /api/access"] = () => new Promise(() => {}) as never;
  globalThis.fetch = (async () => new Promise(() => {})) as typeof fetch;
  await section("RemoteAccessSection");
  assert.ok($("[role=status][aria-label='Loading remote access'] .shimmer"), "the sweep");
  assert.equal($$("[role=status][aria-label='Loading remote access'] .kin-skeleton").length > 5, true);
});

// ---------- Computer ----------

test("Computer: the address is checked, the note needs an address, and Use Kinbot's browser clears it", async () => {
  routes["GET /t3/.well-known/t3/environment"] = () => ({
    label: "Test computer",
    serverVersion: "1.2.3",
    orchestrationProtocolVersion: 2,
  });
  settings.desktop = { url: "https://desk.ts.net:6080/vnc.html", howTo: "xdotool" };
  m.useApp.setState({ settings });
  await section("ComputerSection");
  assert.match(text(), /The Computer view shows desk\.ts\.net:6080/);
  assert.match(text(), /1\.2\.3/);
  assert.match(text(), /Connected/, "the connection is a pill");
  await click(buttonNamed("Use Kinbot's browser"));
  await settle();
  assert.deepEqual(puts().at(-1), { desktop: null });
  assert.match(text(), /Bots use Kinbot's browser/);
});

// ---------- Vault ----------

const LOGIN = {
  id: "v1",
  type: "login",
  title: "GitHub",
  website: "github.com",
  username: "nitoba",
  domain: "github.com",
  hasPassword: true,
  createdAt: "",
  updatedAt: "",
};
const CONTACT = {
  id: "v2",
  type: "contact",
  title: "Home address",
  street: "Rua A",
  city: "Floripa",
  createdAt: "",
  updatedAt: "",
};

test("Vault: logins and contact info are two lists with a search, an Add item menu and the exports", async () => {
  routes["GET /api/vault"] = () => ({ items: [LOGIN, CONTACT] });
  await section("VaultSection");
  assert.deepEqual(
    $$("section[aria-label]").map((group) => group.getAttribute("aria-label")),
    ["Logins", "Contact info"],
  );
  assert.ok(labeled("Search Vault")!.getAttribute("placeholder") === "Search 2 items");
  await typeInto(labeled("Search Vault"), "home");
  assert.ok(!text().includes("GitHub") && text().includes("Home address"), "search narrows the lists");
  await typeInto(labeled("Search Vault"), "zzz");
  assert.match(text(), /No matches/);
  await typeInto(labeled("Search Vault"), "");
  await click(labeled("Add item"));
  assert.deepEqual(
    $$("[role=menuitem]").map((item) => item.textContent),
    ["Login", "Contact info", "Import from CSV…"],
  );
  // (#245) Buttons that fetch with the page's key: no address downloads the passwords by itself.
  const buttons = $$("button").map((button) => button.textContent!.trim());
  for (const name of ["Export logins (CSV)", "Export contact info (CSV)"])
    assert.ok(buttons.includes(name), `${name} is still there`);
});

test("Vault: the eye fetches the password on demand, shows it with a countdown and Copy, and hides it", async () => {
  routes["GET /api/vault"] = () => ({ items: [LOGIN] });
  routes["GET /api/vault/v1?reveal=1"] = () => ({ ...LOGIN, password: "gh-7Kq!2vRz" });
  await section("VaultSection");
  assert.equal(calls.filter((call) => call.url.includes("reveal")).length, 0, "no password came with the list");
  await click(labeled("Reveal GitHub password"));
  await settle();
  assert.ok($("[aria-label='Revealed password']"));
  assert.match(text(), /Revealed · GitHub password/);
  assert.match(text(), /gh-7Kq!2vRz/);
  assert.match(text(), /Hides in 30 s/);
  assert.ok(buttonNamed("Copy"));
  await click(labeled("Hide password"));
  assert.ok(!text().includes("gh-7Kq!2vRz"));
});

test("Vault: an item's row menu opens it, and an empty vault says how to start", async () => {
  routes["GET /api/vault"] = () => ({ items: [LOGIN] });
  routes["GET /api/vault/v1?reveal=1"] = () => ({ ...LOGIN, password: "pw" });
  await section("VaultSection");
  await click(labeled("GitHub options"));
  assert.deepEqual(
    $$("[role=menuitem]").map((item) => item.textContent),
    ["Open", "Edit", "Copy username", "Copy password"],
  );
  await unmount();
  routes["GET /api/vault"] = () => ({ items: [] });
  m.useApp.setState({ vault: null });
  await section("VaultSection");
  assert.match(text(), /Nothing saved yet/);
});

test("Vault: while it loads there are shimmer rows, and a failure offers Retry", async () => {
  routes["GET /api/vault"] = () => Response.json({ error: "Vault is locked" }, { status: 503 });
  await section("VaultSection");
  assert.match(text(), /Vault is locked/);
  routes["GET /api/vault"] = () => ({ items: [LOGIN] });
  await click(buttonNamed("Retry"));
  await settle();
  assert.match(text(), /GitHub/);
  await unmount();
  m.useApp.setState({ vault: null });
  globalThis.fetch = (async () => new Promise(() => {})) as typeof fetch;
  await section("VaultSection");
  assert.ok($("[role=status][aria-label='Loading Vault'] .kin-skeleton"), "the rows are on their way");
});

// ---------- Machines ----------

const machine = (environmentId: string, label: string, extra: Record<string, unknown> = {}) => ({
  environmentId,
  label,
  local: false,
  status: "online",
  lastSeenAt: null,
  t3Version: "0.1.29",
  kinbotVersion: null,
  laptop: false,
  route: "direct",
  paired: true,
  lastError: null,
  ...extra,
});

test("Machines: the linked computers with their state, and Link a computer says how", async () => {
  routes["GET /api/machines?fresh=1"] = () => ({
    machines: [
      machine("local-env", "nitoba-pc", { local: true, route: "local", kinbotVersion: "0.2.0" }),
      machine("env-nas", "nas", { status: "asleep" }),
      machine("env-old", "old-thinkpad", { status: "unreachable", route: "none", paired: false, laptop: true }),
    ],
    linksSupported: true,
  });
  await section("MachinesSection");
  assert.deepEqual(
    $$("[data-machine]").map((row) => [row.dataset.machine, row.dataset.machineStatus]),
    [
      ["local-env", "online"],
      ["env-nas", "asleep"],
      ["env-old", "unreachable"],
    ],
  );
  assert.match($("[data-machine=local-env]")!.textContent!, /Runs Kinbot/);
  assert.match($("[data-machine=env-nas]")!.textContent!, /Asleep/);
  assert.ok(!text().includes("t3 auth pairing create"));
  await click(buttonNamed("Link a computer"));
  assert.match(text(), /Linked environments/);
  assert.match(text(), /t3 auth pairing create/);
});

test("Machines: the preferred machine saves, and the failover rows show only with a cluster", async () => {
  routes["GET /api/machines?fresh=1"] = () => ({
    machines: [machine("local-env", "nitoba-pc", { local: true, route: "local" }), machine("env-nas", "nas")],
    linksSupported: true,
  });
  routes["GET /api/cluster/status"] = () => ({ enabled: true, peers: [] });
  routes["POST /api/cluster/join-code"] = () => ({
    code: "TB-ABC123",
    expiresAt: "2099-01-01T00:00:00Z",
    clusterId: "c",
  });
  await section("MachinesSection");
  await choose("Preferred machine", "env-nas");
  assert.deepEqual(puts().at(-1), {
    codingWork: {
      preferred: { environmentId: "env-nas", label: "nas" },
      fallback: { environmentId: "local", label: "This machine" },
    },
  });
  await click(buttonNamed("Generate join code"));
  await settle();
  assert.match(text(), /TB-ABC123/);
  assert.ok(buttonNamed("Join another node"));
});

test("Machines: while T3 answers the list is shimmer", async () => {
  globalThis.fetch = (async () => new Promise(() => {})) as typeof fetch;
  await section("MachinesSection");
  assert.ok($("[role=status][aria-label='Loading machines'] .kin-skeleton"));
});

// ---------- Updates ----------

const SYSTEM = (extra: Record<string, unknown> = {}) => ({
  version: "0.1.29",
  installed: true,
  service: true,
  latest: {
    version: "0.2.0",
    url: "https://example.test/r",
    notes: "## What's new\n- Many chats per bot\n",
    publishedAt: "2026-12-06T00:00:00Z",
  },
  current: null,
  updateAvailable: true,
  error: null,
  checkedAt: "2026-12-07T00:00:00Z",
  auto: false,
  waiting: null,
  notice: null,
  ...extra,
});

test("Updates: a newer version shows its notes, and Install and restart calls the gateway", async () => {
  routes["GET /api/system"] = () => SYSTEM();
  routes["POST /api/system/update"] = () => ({ started: false, version: "0.2.0" });
  routes["GET /api/system?check=1"] = () => SYSTEM();
  await section("UpdatesSection");
  assert.match(text(), /Kinbot 0\.2\.0 is ready/);
  assert.match(text(), /You have 0\.1\.29/);
  assert.match(text(), /Many chats per bot/);
  await click(buttonNamed("Install and restart"));
  await settle();
  assert.equal(sent("POST", "/api/system/update").length, 1);
});

test("Updates: Install automatically saves, and says when this copy can't update itself", async () => {
  routes["GET /api/system"] = () => SYSTEM();
  routes["PUT /api/system/auto-update"] = (call) => ({ auto: call.body.auto, waiting: null, notice: null });
  await section("UpdatesSection");
  await click($("[role=switch][aria-label='Update automatically']"));
  await settle();
  assert.deepEqual(sent("PUT", "/api/system/auto-update")[0].body, { auto: true });
  assert.equal($("[role=switch][aria-label='Update automatically']")!.getAttribute("aria-checked"), "true");
  await unmount();
  routes["GET /api/system"] = () => SYSTEM({ installed: false, service: false });
  await section("UpdatesSection");
  assert.match(text(), /Needs Kinbot installed with the installer/);
  assert.match(text(), /git pull/);
  assert.equal(
    $("[role=switch][aria-label='Update automatically']")!.hasAttribute("disabled"),
    false,
    "still changeable, as the old pane left it",
  );
});

test("Updates: up to date, Check now asks again; an update that was undone says why, and is in History", async () => {
  routes["GET /api/system"] = () =>
    SYSTEM({
      updateAvailable: false,
      latest: null,
      lastUpdate: {
        phase: "rolledBack",
        from: "0.1.29",
        to: "0.1.30",
        at: "2026-12-06T10:00:00Z",
        reason: "v0.1.30 didn't start",
        restored: true,
      },
    });
  routes["GET /api/system?check=1"] = () => SYSTEM({ updateAvailable: false, latest: null });
  await section("UpdatesSection");
  assert.match(text(), /Kinbot is up to date/);
  assert.ok($("[data-testid=update-outcome]"), "why the last update didn't stay");
  assert.match(text(), /Update undone/);
  assert.ok($("[data-history=rolledBack]"), "and the History row");
  await click(buttonNamed("Check now"));
  await settle();
  assert.equal(calls.filter((call) => call.url === "/api/system?check=1").length, 1);
});

test("Updates: the version that is running is in the list once, with the day it was installed", async () => {
  const release = { version: "0.2.1", url: "https://example.invalid", notes: "- a", publishedAt: null };
  routes["GET /api/system"] = () =>
    SYSTEM({
      version: "0.2.1",
      updateAvailable: false,
      latest: release,
      current: release,
      lastUpdate: {
        phase: "done",
        from: "0.2.0",
        to: "0.2.1",
        at: "2026-12-09T12:00:00Z",
        reason: null,
        restored: null,
      },
    });
  await section("UpdatesSection");
  const rows = $$(".kf-row").filter((row) => row.textContent!.startsWith("0.2.1"));
  assert.equal(rows.length, 1);
  assert.match(rows[0].textContent!, /Running now\s· Dec 9, installed/);
});

test("Updates: while the check runs there's a shimmer card, and a failure can be asked again", async () => {
  globalThis.fetch = (async () => new Promise(() => {})) as typeof fetch;
  await section("UpdatesSection");
  assert.ok($("[role=status][aria-label='Checking for updates'] .kin-skeleton"));
  await unmount();
  let up = false;
  globalThis.fetch = (async (url: string) =>
    up || String(url).includes("check")
      ? Response.json(SYSTEM({ updateAvailable: false, latest: null }))
      : Response.json({ error: "x" }, { status: 503 })) as typeof fetch;
  await section("UpdatesSection");
  assert.match(text(), /Couldn't check for updates/);
  up = true;
  await click(buttonNamed("Check now"));
  await settle();
  assert.match(text(), /Kinbot is up to date/);
});

// ---------- Usage stats ----------

const TELEMETRY = (extra: Record<string, unknown> = {}) => ({
  enabled: false,
  asked: true,
  installId: "a7f3-e1",
  endpoint: "https://stats.example",
  lastSentAt: null,
  lastError: null,
  blockedBy: null,
  ...extra,
});

test("Usage stats: the switch saves, the JSON of the next ping is on the page, Reset makes a new install ID", async () => {
  let status: any = TELEMETRY();
  routes["GET /api/telemetry"] = () => status;
  routes["PUT /api/telemetry"] = (call) => (status = TELEMETRY({ enabled: call.body.enabled }));
  routes["GET /api/telemetry/preview"] = () => ({ version: "0.1.29", install: status.installId, bots: "5-9" });
  routes["POST /api/telemetry/reset-id"] = () => (status = TELEMETRY({ installId: "b2c4-d9" }));
  await section("UsageStatsSection");
  assert.match(text(), /What would be sent today/);
  assert.match($("pre[aria-label='Next usage stats ping']")!.textContent!, /"bots": "5-9"/);
  assert.match(text(), /Last sent.*Never/);
  await click($("[role=switch][aria-label='Share anonymous usage stats']"));
  await settle();
  assert.deepEqual(sent("PUT", "/api/telemetry")[0].body, { enabled: true });
  await click(buttonNamed("Reset"));
  await settle();
  assert.equal(sent("POST", "/api/telemetry/reset-id").length, 1);
  assert.match(text(), /b2c4-d9/);
  assert.equal(calls.filter((call) => call.url === "/api/telemetry/preview").length, 2, "the preview is built again");
});

test("Usage stats: a DO_NOT_TRACK computer can't turn them on, and says why", async () => {
  routes["GET /api/telemetry"] = () => TELEMETRY({ blockedBy: "DO_NOT_TRACK" });
  routes["GET /api/telemetry/preview"] = () => ({});
  await section("UsageStatsSection");
  assert.match(text(), /DO_NOT_TRACK/);
  assert.equal($("[role=switch][aria-label='Share anonymous usage stats']")!.hasAttribute("disabled"), true);
});

// ---------- one sentence, once ----------

/** The text of every element that has no element inside it and says something: a sentence a person reads. */
const sentences = () =>
  $$("main *")
    .filter((el) => el.children.length === 0 && (el.textContent ?? "").trim().length >= 40)
    .map((el) => el.textContent!.replace(/\s+/g, " ").trim());

test("no section says the same sentence twice", async () => {
  routes["GET /api/vault"] = () => ({ items: [LOGIN, CONTACT] });
  routes["GET /api/access"] = () => access();
  routes["GET /api/system"] = () => SYSTEM();
  routes["GET /api/telemetry"] = () => TELEMETRY();
  routes["GET /api/telemetry/preview"] = () => ({ a: 1 });
  routes["GET /api/machines?fresh=1"] = () => ({
    machines: [machine("local-env", "pc", { local: true, route: "local" })],
    linksSupported: true,
  });
  routes["GET /t3/.well-known/t3/environment"] = () => ({
    label: "pc",
    serverVersion: "1",
    orchestrationProtocolVersion: 2,
  });
  browser("granted", { registered: true, devices: 1 });
  for (const id of [
    "appearance",
    "notifications",
    "bots",
    "vault",
    "machines",
    "remote-access",
    "computer",
    "updates",
    "usage-stats",
  ]) {
    m.useApp.setState({ settingsSection: id, settings });
    await mount(h(m.SettingsPage, { narrow: false, onBack: () => {} }));
    await settle();
    const seen = sentences();
    const repeated = seen.filter((line, index) => seen.indexOf(line) !== index);
    assert.deepEqual(repeated, [], `${id}: a sentence is on the page twice`);
    await unmount();
  }
});

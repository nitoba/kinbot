// The review round of PR #104 (issue #92, front 4). The "…" menus and Vault's "Add item" work by keyboard, and a
// dialog opened from one gives the focus back; the Permissions copy doesn't promise what T3 doesn't enforce; the phone can
// change the default access; the Vault's revealed password hides itself, clears with its item and leaves with the page; the
// rules editor returns the focus; Updates says an error once; and the parity of what the old panels did, which the first
// round of tests left out: Vault remove and CSV import, Full access confirmed from this page, the way off and the password
// of Remote access, pairing, Unpair and the cluster, a failed push test, and a usage stats load that fails.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("settings-parity", (path) =>
  [
    `export { AppearanceSection } from ${path("components/kinbot/SettingsAppearance.tsx")};`,
    `export { NotificationsSection } from ${path("components/kinbot/SettingsNotifications.tsx")};`,
    `export { BotsSection } from ${path("components/kinbot/SettingsBotsPage.tsx")};`,
    `export { PermissionsSection } from ${path("components/kinbot/SettingsBots.tsx")};`,
    `export { RemoteAccessSection } from ${path("components/kinbot/SettingsRemote.tsx")};`,
    `export { VaultSection } from ${path("components/kinbot/SettingsVault.tsx")};`,
    `export { MachinesSection } from ${path("components/kinbot/SettingsMachines.tsx")};`,
    `export { UpdatesSection, UsageStatsSection } from ${path("components/kinbot/SettingsSystem.tsx")};`,
    `export { SettingsPage } from ${path("components/kinbot/SettingsPage.tsx")};`,
    `export { DefaultFullAccessDialog } from ${path("components/kinbot/AccessLevel.tsx")};`,
    `export { searchActions } from ${path("lib/kinbot/searchActions.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h, mount, unmount, click, typeInto, buttonNamed, act, flush } = env;
const m = env.mod as any;
Object.defineProperty(globalThis, "location", { configurable: true, value: env.window.location });
after(() => env.close());

type Call = { method: string; url: string; body?: any };
let calls: Call[];
let routes: Record<string, (call: Call) => unknown>;
let settings: Record<string, unknown>;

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
  settings = {
    userName: "Person",
    theme: "dark",
    palette: "kinbot",
    accent: "bot",
    timezone: "",
    autoReview: true,
    chatPermissions: true,
    rules: { alwaysAsk: ["Ask before buying"], allowWithoutAsking: [] },
    sections: ["Work", "Home"],
    beta: { projects: false },
    desktop: null,
  };
  routes = {
    "PUT /api/settings": (call) => (settings = { ...settings, ...call.body, confirmFullAccess: undefined }),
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
const sent = (method: string, url: string) => calls.filter((call) => call.method === method && call.url === url);
function Live({ name, ...props }: { name: string }) {
  return h(m[name], { settings: m.useApp((state: { settings: unknown }) => state.settings), ...props });
}
const section = async (name: string, props: Record<string, unknown> = {}) => {
  await mount(h(Live, { name, ...props }));
  await settle();
};
/** A key pressed on whatever has the focus, as the browser sends it. */
const press = (key: string, extra: Record<string, unknown> = {}) =>
  act(async () => {
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(new env.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }));
    await flush();
  });
/** The focus is on this control: compared by name, never by element. */
const focusedLabel = () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;
const items = () => $$("[role^=menuitem]");
const activeItem = () => document.activeElement?.textContent;
// The segment shows the short word ("Full"); its name is the level's.
const full = () => $('[role=radiogroup][aria-label="Atlas\'s access"] [role=radio][aria-label="Full access"]');
const group = (name: string) => $(`section[aria-label="${name}"]`)!;
const auto = () => $("[role=switch][aria-label='Update automatically']")!;
/** Enter or Space on a button is a click: that is what a browser does with the key. */
const activate = () => click(document.activeElement);

// ---------- the menus, by keyboard ----------

test("a … menu: the focus goes in, the arrows move, Escape and Tab leave, Enter chooses, the focus comes back", async () => {
  routes["PUT /api/bots/dev"] = () => ({});
  routes["GET /api/bots"] = () => ({
    bots: [bot("atlas", { primary: true }), bot("dev", { section: "Home" }), bot("casa")],
  });
  await section("BotsSection");
  labeled("Dev options")!.focus();
  await click(labeled("Dev options"));
  await settle();
  assert.deepEqual(
    items().map((item) => [item.getAttribute("role"), item.getAttribute("aria-checked"), item.textContent]),
    [
      ["menuitemradio", "true", "Move to Work✓"],
      ["menuitemradio", "false", "Move to Home"],
      ["menuitemradio", "false", "No section"],
      ["menuitem", null, "Apps and tools"], // ("Acesso fino") what the bot may do in each app
    ],
    "the current section is a radio item that says it is checked",
  );
  assert.equal(activeItem(), "Move to Work✓", "the focus went into the menu");
  await press("ArrowDown");
  assert.equal(activeItem(), "Move to Home");
  await press("ArrowDown");
  await press("ArrowDown");
  await press("ArrowDown");
  assert.equal(activeItem(), "Move to Work✓", "the arrows wrap");
  await press("ArrowUp");
  assert.equal(activeItem(), "Apps and tools");
  await press("Home");
  assert.equal(activeItem(), "Move to Work✓");
  await press("End");
  assert.equal(activeItem(), "Apps and tools");

  await press("Escape");
  assert.equal(items().length, 0, "Escape closes it");
  assert.equal(focusedLabel(), "Dev options", "and the focus is back on the trigger");
  await click(labeled("Dev options"));
  await settle();
  await press("Tab");
  assert.equal(items().length, 0, "Tab leaves");

  await click(labeled("Dev options"));
  await settle();
  await press("ArrowDown");
  await activate();
  await settle();
  assert.deepEqual(sent("PUT", "/api/bots/dev")[0].body, { section: "Home", pinned: false }, "Enter on Move to Home");
  assert.equal(focusedLabel(), "Dev options", "the moved bot's menu has the focus, not the page");
});

test("a section's … reaches Move up, Move down and Delete section by keyboard, and the confirm keeps the focus", async () => {
  await section("BotsSection");
  labeled("Work section options")!.focus();
  await click(labeled("Work section options"));
  await settle();
  assert.deepEqual(
    items().map((item) => item.textContent),
    ["Move up", "Move down", "Delete section"],
  );
  await press("End");
  await activate();
  await settle();
  assert.ok($("[role=group][aria-label='Delete Work?']"), "it asks in place");
  assert.equal(activeItem(), "Cancel", "the focus is on the safe answer, not lost with the menu");
  await activate();
  await settle();
  assert.equal(focusedLabel(), "Work section options", "Cancel gives the focus back to the section's …");
  assert.deepEqual(sent("PUT", "/api/settings"), [], "nothing was deleted");
});

test("Vault's Add item: the focus goes in, the arrows reach Contact info, a dialog opens and gives the focus back", async () => {
  routes["GET /api/vault"] = () => ({ items: [LOGIN] });
  await section("VaultSection");
  labeled("Add item")!.focus();
  await click(labeled("Add item"));
  await settle();
  assert.deepEqual(
    items().map((item) => item.textContent),
    ["Login", "Contact info", "Import from CSV…"],
  );
  assert.equal(activeItem(), "Login");
  await press("ArrowDown");
  assert.equal(activeItem(), "Contact info");
  await activate();
  await settle();
  assert.ok($("[role=dialog]"), "the dialog for a new contact");
  await press("Escape");
  await settle();
  assert.ok(!$("[role=dialog]"), "closed");
  assert.equal(focusedLabel(), "Add item", "the focus came back to the button that opened it");
});

test("Vault's row menu: Copy username and Copy password by keyboard", async () => {
  routes["GET /api/vault"] = () => ({ items: [LOGIN] });
  routes["GET /api/vault/v1?reveal=1"] = () => ({ ...LOGIN, password: "s3cret" });
  const copied: string[] = [];
  Object.defineProperty(env.window.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (value: string) => void copied.push(value) },
  });
  await section("VaultSection");
  labeled("GitHub options")!.focus();
  await click(labeled("GitHub options"));
  await settle();
  assert.deepEqual(
    items().map((item) => item.textContent),
    ["Open", "Edit", "Copy username", "Copy password"],
  );
  await press("ArrowDown");
  await press("ArrowDown");
  assert.equal(activeItem(), "Copy username");
  await activate();
  await settle();
  await click(labeled("GitHub options"));
  await settle();
  await press("End");
  await activate();
  await settle();
  assert.deepEqual(copied, ["nitoba", "s3cret"]);
});

// ---------- Vault: the revealed password ----------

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

test("Vault: a login somebody else wrote over says who did, and the earlier one is brought back or let go", async () => {
  const changed = { ...LOGIN, earlier: { at: "2026-12-23T12:00:00Z", by: "Ana" } };
  routes["GET /api/vault"] = () => ({ items: [changed] });
  routes["POST /api/vault/v1/earlier"] = () => ({ ...LOGIN, username: "back" });
  for (const [label, back] of [
    ["Bring it back", true],
    ["Keep the new one", false],
  ] as const) {
    calls = [];
    await section("VaultSection");
    assert.match(text(), /Changed by Ana/);
    await click(buttonNamed("GitHub"));
    await settle();
    assert.match($("[data-testid=vault-earlier]")!.textContent!, /Ana changed this login on .*its password too/);
    await click(buttonNamed(label));
    await settle();
    assert.deepEqual(
      sent("POST", "/api/vault/v1/earlier").map((call) => call.body),
      [{ back }],
    );
    assert.ok(!$("[data-testid=vault-earlier]"), "settled");
    await unmount();
  }
});

test("Vault: a revealed password is announced, scrolled to, hidden at 30 s, cleared with its item and with the page", async () => {
  routes["GET /api/vault"] = () => ({ items: [LOGIN] });
  routes["GET /api/vault/v1?reveal=1"] = () => ({ ...LOGIN, password: "gh-secret" });
  const scrolled: string[] = [];
  env.window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.getAttribute("aria-label") ?? "");
  };
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const live = new Set<unknown>();
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
    const id = realSet(...args);
    live.add(id);
    return id;
  }) as typeof setInterval;
  globalThis.clearInterval = ((id: Parameters<typeof clearInterval>[0]) => {
    live.delete(id);
    realClear(id);
  }) as typeof clearInterval;
  try {
    await section("VaultSection");
    await click(labeled("Reveal GitHub password"));
    await settle();
    assert.match(text(), /gh-secret/);
    assert.deepEqual(scrolled, ["Revealed password"], "it came into view");
    assert.match(
      $("[role=status][aria-live=polite]")!.textContent!,
      /GitHub password revealed\. It hides in 30 seconds/,
    );
    await act(async () => mock.timers.tick(29_000));
    assert.match(text(), /Hides in 1 s/);
    await act(async () => mock.timers.tick(1_000));
    assert.ok(!text().includes("gh-secret"), "gone at 30 s");
    assert.equal(live.size, 0, "and its timer with it");

    await click(labeled("Reveal GitHub password"));
    await settle();
    assert.match(text(), /gh-secret/);
    await click(labeled("Hide password"));
    await settle();
    assert.ok(!text().includes("gh-secret"));
    assert.equal(focusedLabel(), "Reveal GitHub password", "Hide held the focus; the eye gets it back");

    await click(labeled("Reveal GitHub password"));
    await settle();
    await act(async () => void m.useApp.setState({ vault: [] }));
    assert.ok(!text().includes("gh-secret"), "the item is gone, so is its password");

    await act(async () => void m.useApp.setState({ vault: [LOGIN] }));
    await settle();
    await click(labeled("Reveal GitHub password"));
    await settle();
    assert.equal(live.size, 1, "one timer while it shows");
    await unmount();
    assert.equal(live.size, 0, "none once the page is gone");
  } finally {
    globalThis.setInterval = realSet;
    globalThis.clearInterval = realClear;
    mock.timers.reset();
  }
});

test("Vault: Remove asks, then deletes from the gateway and from the list", async () => {
  routes["GET /api/vault"] = () => ({ items: [LOGIN] });
  routes["DELETE /api/vault/v1"] = () => ({ ok: true });
  await section("VaultSection");
  await click(buttonNamed("GitHub"));
  await settle();
  await click(buttonNamed("Remove"));
  assert.equal(sent("DELETE", "/api/vault/v1").length, 0, "the first press only asks");
  assert.ok(buttonNamed("Remove for good"));
  await click(buttonNamed("Remove for good"));
  await settle();
  assert.equal(sent("DELETE", "/api/vault/v1").length, 1);
  assert.ok(!$("[data-item=v1]"), "gone from the list");
  assert.match(text(), /Nothing saved yet/);
});

test("Vault: a CSV is read on this device, shown, and imported in one call", async () => {
  routes["GET /api/vault"] = () => ({ items: [] });
  routes["POST /api/vault/import"] = () => ({ added: 1, updated: 0, skipped: 0 });
  await section("VaultSection");
  await click(labeled("Add item"));
  await settle();
  await click(items().find((item) => item.textContent === "Import from CSV…"));
  await settle();
  const file = new env.window.File(
    ["name,url,username,password,note\nGitHub,https://github.com,nitoba,hunter2,\n"],
    "logins.csv",
    {
      type: "text/csv",
    },
  );
  const input = $<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new env.window.Event("change", { bubbles: true }));
    await flush();
  });
  await settle();
  assert.match(text(), /logins\.csv/);
  assert.match(text(), /1 login/);
  assert.equal(sent("POST", "/api/vault/import").length, 0, "nothing is sent until Import");
  await click(buttonNamed("Import 1 items"));
  await settle();
  const [call] = sent("POST", "/api/vault/import");
  assert.equal(call.body.items.length, 1);
  assert.deepEqual([call.body.items[0].type, call.body.items[0].username], ["login", "nitoba"]);
});

// ---------- Permissions ----------

test("Permissions says what is true: Never rules are enforced by Kinbot, the Always ask list is only an instruction", async () => {
  m.useApp.setState({ settingsSection: "permissions" });
  await mount(h(m.SettingsPage, { narrow: false, onBack: () => {} }));
  await settle();
  assert.match(text(), /They are instructions the bots follow; Kinbot doesn't enforce them\./);
  assert.match(text(), /Kinbot enforces the Always allow and Never allow rules above/);
  assert.match(text(), /nothing stops one that doesn't/);
  assert.match(text(), /Bots are told to stop and ask when an action matches, even with full access\./);
  assert.doesNotMatch(text(), /Wins over full access|apply to every bot, even with full access/);
});

test("Permissions on a phone can change the default for new bots", async () => {
  await section("PermissionsSection", { narrow: true });
  assert.ok($("[data-setting='permissions.default']"), "the deep link has somewhere to land");
  await click(labeled("Approvals"));
  await click($("[role=option][data-value=full]"));
  await settle();
  assert.equal(sent("PUT", "/api/settings").length, 0, "Full access asks first");
  await click(buttonNamed("Make it the default"));
  await settle();
  assert.deepEqual(sent("PUT", "/api/settings").at(-1)!.body, {
    autoReview: false,
    confirmFullAccess: true,
    confirmedBots: ["atlas", "dev", "casa"],
  });
});

test("Permissions: Full access as the default asks, names the bots without their own level, and lowering never asks (#224)", async () => {
  m.useApp.setState({
    bots: {
      atlas: bot("atlas"),
      scout: bot("scout", { hidden: true }),
      iris: bot("iris", { accessLevel: "ask-first" }),
    },
  });
  await section("PermissionsSection");
  assert.match(text(), /New bots, and bots without their own level:/, "the label says who it reaches");
  const pick = async (value: string) => {
    await click(labeled("Approvals"));
    await click($(`[role=option][data-value=${value}]`));
    await settle();
  };
  await pick("full");
  const asked = $("[role=dialog]")!.textContent!;
  assert.match(asked, /Make Full access the default\?/);
  assert.deepEqual(
    $$("[role=dialog] [data-bot]").map((item) => [item.textContent, Boolean(item.querySelector("svg, img, canvas"))]),
    [
      ["Atlasatlas", true],
      ["Scoutscout", true],
    ],
    "each with its face and its folder's name",
  );
  assert.match(asked, /Scout/, "a hidden bot is reached too, so it is named");
  assert.doesNotMatch(asked, /Iris/, "a bot with its own level is not reached");
  await click(buttonNamed("Cancel"));
  await settle();
  assert.equal(sent("PUT", "/api/settings").length, 0, "asking is not saving");
  assert.equal(labeled("Approvals")!.getAttribute("data-value"), "auto");

  m.useApp.setState({ settings: (settings = { ...settings, autoReview: false }) });
  await settle();
  await pick("auto");
  assert.ok(!$("[role=dialog]"), "lowering never asks");
  assert.deepEqual(sent("PUT", "/api/settings").at(-1)!.body, { autoReview: true });
});

test("⌘K's Toggle Auto-review asks the same question before Full access, and turns it back on without asking (#224)", async () => {
  const toggle = () =>
    m
      .searchActions(undefined)
      .find((action: { id: string }) => action.id === "auto-review")!
      .run();
  m.useApp.setState({ bots: { atlas: bot("atlas") }, settings: { ...settings, autoReview: true } as never });
  toggle();
  assert.deepEqual(m.useApp.getState().dialog, { kind: "default-full-access" });
  await settle();
  assert.equal(sent("PUT", "/api/settings").length, 0);
  await mount(h(m.DefaultFullAccessDialog));
  assert.match($("[role=dialog]")!.textContent!, /Atlas/);
  await click(buttonNamed("Make it the default"));
  await settle();
  assert.equal(m.useApp.getState().dialog, null);
  assert.deepEqual(sent("PUT", "/api/settings").at(-1)!.body, {
    autoReview: false,
    confirmFullAccess: true,
    confirmedBots: ["atlas"],
  });
  toggle();
  await settle();
  assert.equal(m.useApp.getState().dialog, null);
  assert.deepEqual(sent("PUT", "/api/settings").at(-1)!.body, { autoReview: true });
});

/** The gateway's answer when the confirmation doesn't name every bot it reaches. */
const stale = () =>
  Response.json({ error: "Send confirmFullAccess: true", code: "confirm-full-access" }, { status: 409 });

test("Permissions: when this page was out of date, the gateway's answer asks the question instead of failing (#224)", async () => {
  const plain = routes["PUT /api/settings"];
  m.useApp.setState({ bots: { atlas: bot("atlas") }, settings: (settings = { ...settings, autoReview: true }) });
  await section("PermissionsSection");
  const pick = async (value: string) => {
    await click(labeled("Approvals"));
    await click($(`[role=option][data-value=${value}]`));
    await settle();
  };
  // A bot made meanwhile: the question, asked again, names it too.
  routes["GET /api/bots"] = () => ({ bots: [bot("atlas"), bot("scout")] });
  routes["GET /api/bot-identities"] = () => ({ bots: [] });
  routes["PUT /api/settings"] = () => stale();
  await pick("full");
  assert.doesNotMatch($("[role=dialog]")!.textContent!, /Scout/);
  await click(buttonNamed("Make it the default"));
  await settle();
  await settle();
  assert.match($("[role=dialog]")!.textContent!, /Make Full access the default\?/);
  assert.equal(labeled("Approvals")!.getAttribute("data-value"), "auto", "what it really is");
  assert.doesNotMatch(text(), /confirmFullAccess/, "never the gateway's English");
  // Cancelled: Try again has only the old answer, so it asks again.
  await click(buttonNamed("Cancel"));
  await settle();
  await click(buttonNamed("Try again"));
  await settle();
  await settle();
  assert.match($("[role=dialog]")!.textContent!, /Scout/);
  routes["PUT /api/settings"] = plain;
  await click(buttonNamed("Make it the default"));
  await settle();
  assert.deepEqual(sent("PUT", "/api/settings").at(-1)!.body, {
    autoReview: false,
    confirmFullAccess: true,
    confirmedBots: ["atlas", "scout"],
  });
  assert.equal(labeled("Approvals")!.getAttribute("data-value"), "full");
});

test("Permissions: choosing Auto-review and then Full access before it saved asks (#224)", async () => {
  m.useApp.setState({ settings: (settings = { ...settings, autoReview: false }) });
  await section("PermissionsSection");
  const plain = routes["PUT /api/settings"];
  const held = Promise.withResolvers<void>();
  routes["PUT /api/settings"] = (call: never) => held.promise.then(() => plain(call)) as never;
  for (const value of ["auto", "full"]) {
    await click(labeled("Approvals"));
    await click($(`[role=option][data-value=${value}]`));
    await settle();
  }
  assert.match($("[role=dialog]")!.textContent!, /Make Full access the default\?/);
  held.resolve();
  await settle();
});

test("Permissions: with no bot to reach, the question says so in Kinbot's words, not as a bot (#224)", async () => {
  m.useApp.setState({ bots: { iris: bot("iris", { accessLevel: "ask-first" }) } });
  await mount(h(m.DefaultFullAccessDialog));
  assert.equal($$("[role=dialog] [data-bot]").length, 0);
  assert.ok($$("[role=dialog] p").some((line) => line.textContent!.startsWith("None. Each of your bots")));
});

test("⌘K's Toggle Auto-review asks again when it reaches a bot the question didn't name (#224)", async () => {
  m.useApp.setState({ bots: { atlas: bot("atlas") }, settings: { ...settings, autoReview: true } as never });
  routes["GET /api/bots"] = () => ({ bots: [bot("atlas"), bot("scout")] });
  routes["GET /api/bot-identities"] = () => ({ bots: [] });
  routes["PUT /api/settings"] = () => stale();
  await mount(h(m.DefaultFullAccessDialog));
  await click(buttonNamed("Make it the default"));
  await settle();
  await settle();
  assert.deepEqual(m.useApp.getState().dialog, { kind: "default-full-access" });
  assert.match($("[role=dialog]")!.textContent!, /Scout/);
});

test("Permissions: Full access asks first from this page, and only the answer saves it", async () => {
  routes["PUT /api/bots/atlas/access"] = () => ({ ok: true });
  routes["GET /api/bots"] = () => ({ bots: [bot("atlas", { primary: true, accessLevel: "full-access" })] });
  await section("PermissionsSection");
  await click(full());
  await settle();
  assert.match(text(), /Give Atlas full access\?/);
  assert.equal(sent("PUT", "/api/bots/atlas/access").length, 0, "asking is not saving");
  await click(buttonNamed("Cancel"));
  await settle();
  assert.equal(sent("PUT", "/api/bots/atlas/access").length, 0);
  await click(full());
  await settle();
  await click(buttonNamed("Give full access"));
  await settle();
  assert.deepEqual(sent("PUT", "/api/bots/atlas/access")[0].body, { level: "full-access", confirmFullAccess: true });
});

test("Permissions: the rules editor gives the focus back, and its hint describes the field", async () => {
  await section("PermissionsSection");
  const add = () => labeled("Add a rule", $("[data-setting='permissions.allow']")!)!;
  await click(add());
  const area = $("textarea")!;
  const hint = document.getElementById(area.getAttribute("aria-describedby")!);
  assert.match(hint!.textContent!, /Name the action and who or what it affects/);
  await press("Escape");
  await settle();
  assert.ok(document.activeElement?.hasAttribute("data-rule-add"), "Escape: back on Add a rule");
  await click(add());
  await click(buttonNamed("Cancel"));
  await settle();
  assert.ok(document.activeElement?.hasAttribute("data-rule-add"), "Cancel: back on Add a rule");
  await click(labeled("Edit rule"));
  await click(buttonNamed("Cancel"));
  await settle();
  assert.ok(document.activeElement?.hasAttribute("data-rule-edit"), "an edit's Cancel: back on its pencil");
});

// ---------- Bots ----------

test("Bots: each role is labelled as what it is, and an archived bot keeps its spending limit and shows its folder", async () => {
  m.useApp.setState({
    bots: {
      atlas: bot("atlas", { primary: true }),
      maker: bot("maker", { creator: true, section: "Work" }),
      casa: bot("casa"),
    },
    projects: { "p-casa": { id: "p-casa", archivedAt: "2026-02-01T00:00:00Z" } },
  });
  routes["GET /api/spend?fresh=1"] = () => ({
    today: "2026-12-07",
    zone: "UTC",
    pricedModels: 0,
    stallMinutes: 20,
    bots: {},
    chats: {},
    runs: {},
    caps: {},
  });
  await section("BotsSection");
  assert.match($("[data-bot=atlas]")!.textContent!, /Lead/);
  assert.match($("[data-bot=maker]")!.textContent!, /Bot Creator/);
  assert.doesNotMatch($("[data-bot=maker]")!.textContent!, /Lead/);
  await click(buttonNamed("Archived bots · 1"));
  assert.match($("[data-bot=casa]")!.textContent!, /\/example\/bots\/casa/, "the folder is on its row");
  assert.match($("[data-setting='bots.spending']")!.textContent!, /Casa/, "and it stays in Spending limits");
});

// ---------- Appearance ----------

test("Appearance: the sidebar is this device's, under This device, and says so", async () => {
  await section("AppearanceSection");
  assert.ok(!labeled("Sidebar", group("Details")), "not with the synced choices");
  assert.ok(labeled("Sidebar", group("This device")));
  assert.match(group("This device").textContent!, /Only on this device/);
});

// ---------- Notifications ----------

const globals = globalThis as Record<string, unknown>;
const define = (key: string, value: unknown) =>
  Object.defineProperty(globals, key, { value, configurable: true, writable: true });
const ENDPOINT = "https://push.example/device-1";
function PushManagerStub() {}

function browser(permission: "default" | "granted" | "denied", { registered = false } = {}) {
  const subscription = permission === "granted" && registered ? { endpoint: ENDPOINT } : null;
  define("Notification", { permission, requestPermission: async () => permission });
  define("PushManager", PushManagerStub);
  const registration = { pushManager: { getSubscription: async () => subscription } };
  Object.defineProperty(env.window.navigator, "serviceWorker", {
    configurable: true,
    value: { ready: Promise.resolve(registration), getRegistration: async () => registration },
  });
  define("window", Object.assign(env.window, { PushManager: PushManagerStub }));
  define("isSecureContext", true);
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) =>
    url.startsWith("/api/push?") || url === "/api/push"
      ? Response.json({ devices: subscription ? 1 : 0, registered: !!subscription })
      : original(url, init)) as typeof fetch;
}

test("Notifications: the browser's permission is on the page, and a test that fails says why and what to do", async () => {
  browser("default");
  await section("NotificationsSection");
  assert.match(text(), /Browser permission: Not asked yet/);
  await unmount();

  browser("granted", { registered: true });
  routes["POST /api/push/test"] = () => ({
    sent: 0,
    removed: 0,
    watching: 0,
    registered: true,
    failures: [{ reason: "service", status: 503 }],
  });
  await section("NotificationsSection");
  assert.match(text(), /Browser permission: Allowed/);
  await click(buttonNamed("Send a test"));
  await settle();
  const outcome = $("[data-test-cause=service]")!;
  assert.match(outcome.textContent!, /The push service isn't answering right now\./, "the cause");
  assert.match(outcome.textContent!, /This isn't about your setup\. Try again in a minute\./, "and the hint");
});

// ---------- Remote access ----------

const access = (extra: Record<string, unknown> = {}) => ({
  password: { set: true, fromEnv: false },
  tailscale: {
    installed: true,
    running: true,
    https: true,
    login: "me",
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

test("Remote access: the password can be changed, and a failed change shows why and reads what is really on", async () => {
  routes["GET /api/access"] = () => access();
  routes["PUT /api/access/password"] = () => access();
  routes["POST /api/access/tunnel"] = () => Response.json({ error: "cloudflared didn't start" }, { status: 500 });
  await section("RemoteAccessSection");
  assert.match(text(), /Password set/);
  await click(buttonNamed("Change"));
  await typeInto(labeled("New password"), "another long one");
  await click(buttonNamed("Save"));
  await settle();
  assert.deepEqual(sent("PUT", "/api/access/password")[0].body, { password: "another long one" });

  const before = sent("GET", "/api/access").length;
  await click($("[role=switch][aria-label='Cloudflare link']"));
  await settle();
  assert.match(text(), /cloudflared didn't start/, "the reason stays on screen");
  assert.equal(sent("GET", "/api/access").length, before + 1, "and the real state is read again");
  assert.equal($("[role=switch][aria-label='Cloudflare link']")!.getAttribute("aria-checked"), "false");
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
  paired: false,
  lastError: null,
  ...extra,
});

test("Machines: what each route does is said, and a computer pairs by one click, by code, and unpairs", async () => {
  routes["GET /api/machines?fresh=1"] = () => ({
    machines: [
      machine("local-env", "pc", { local: true, route: "local" }),
      machine("e-paired", "nas", { paired: true }),
      machine("e-auto", "mini", { route: "linked", canAutoPair: true }),
      machine("e-code", "studio", { route: "linked" }),
    ],
    linksSupported: true,
  });
  routes["DELETE /api/machines/e-paired/pair"] = () => ({});
  routes["POST /api/machines/e-auto/auto-pair"] = () => ({ environmentId: "e-auto", baseUrl: "x" });
  routes["POST /api/machines/e-code/pair"] = () => ({ environmentId: "e-code", baseUrl: "x" });
  await section("MachinesSection");
  assert.match($("[data-machine=e-paired]")!.textContent!, /Direct: live threads, files, MCP & handoffs/);
  assert.match(
    $("[data-machine=e-code]")!.textContent!,
    /Through the link between the computers: read and message threads/,
  );
  await click(buttonNamed("Unpair"));
  await settle();
  assert.equal(sent("DELETE", "/api/machines/e-paired/pair").length, 1);
  await click(buttonNamed("Connect"));
  await settle();
  assert.equal(sent("POST", "/api/machines/e-auto/auto-pair").length, 1);
  await click(buttonNamed("Pair"));
  await typeInto(labeled("Pairing code from studio"), "ABC-123");
  await click(buttonNamed("Pair"));
  await settle();
  assert.deepEqual(sent("POST", "/api/machines/e-code/pair")[0].body, { code: "ABC-123" });
});

test("Machines: a node joins with a code, syncs, and is removed only after a confirm that can fail", async () => {
  const peer = { id: "p1", label: "truenas", url: "https://truenas.ts.net:8443", lastSyncedAt: null, lastError: null };
  let peers = [peer];
  routes["GET /api/cluster/status"] = () => ({ enabled: true, peers });
  routes["GET /api/bots"] = () => ({ bots: [] });
  routes["POST /api/cluster/join"] = () => ({ clusterId: "c", peer, synced: { pulled: 0, pushed: 0 } });
  routes["POST /api/cluster/sync"] = () => ({ results: [{ peer: "truenas", pulled: 1, pushed: 0 }] });
  routes["DELETE /api/cluster/peers"] = () => Response.json({ error: "Peer is busy" }, { status: 500 });
  await section("MachinesSection");

  await click(buttonNamed("Join another node"));
  await typeInto(labeled("Peer Kinbot HTTPS URL"), "https://nas.ts.net:8443");
  await typeInto(labeled("Join code"), "TB-AAA111");
  await click(buttonNamed("Join"));
  await settle();
  assert.deepEqual(sent("POST", "/api/cluster/join")[0].body, {
    peerUrl: "https://nas.ts.net:8443",
    code: "TB-AAA111",
  });
  await click(buttonNamed("Sync now"));
  await settle();
  assert.equal(sent("POST", "/api/cluster/sync").length, 1);

  await click(buttonNamed("Remove"));
  assert.ok($("[role=group][aria-label='Remove truenas?']"), "it asks first");
  assert.equal(sent("DELETE", "/api/cluster/peers").length, 0);
  await click(buttonNamed("Cancel"));
  assert.ok(!$("[role=group][aria-label='Remove truenas?']"));
  await click(buttonNamed("Remove"));
  await click($$("button", $("[role=group][aria-label='Remove truenas?']")!).find((b) => b.textContent === "Remove"));
  await settle();
  assert.deepEqual(sent("DELETE", "/api/cluster/peers")[0].body, { peer: peer.url });
  assert.match(text(), /truenas/, "a failed removal leaves the node where it was");
  routes["DELETE /api/cluster/peers"] = () => {
    peers = [];
    return { peers: [] };
  };
  await click($$("button", $("[role=group][aria-label='Remove truenas?']")!).find((b) => b.textContent === "Remove"));
  await settle();
  assert.ok(!text().includes("truenas.ts.net"), "and a good one takes it off the list");
});

// ---------- Updates and Usage stats ----------

const SYSTEM = (extra: Record<string, unknown> = {}) => ({
  version: "0.1.29",
  installed: false,
  service: false,
  latest: null,
  current: null,
  updateAvailable: false,
  error: null,
  checkedAt: null,
  auto: false,
  waiting: null,
  notice: null,
  ...extra,
});

test("Updates: when the gateway fails, the error is said once and Install automatically says it is unavailable", async () => {
  routes["GET /api/system"] = () => Response.json({ error: "Gateway is restarting" }, { status: 503 });
  await section("UpdatesSection");
  assert.equal(text().split("Gateway is restarting").length - 1, 1, "once");
  assert.match(text(), /Unavailable/);
  assert.equal($$(".kin-skeleton").length, 0, "no shimmer left waiting for an answer that isn't coming");
});

test("Updates: a failed Install automatically puts the switch back and says why", async () => {
  routes["GET /api/system"] = () => SYSTEM();
  routes["PUT /api/system/auto-update"] = () => Response.json({ error: "Couldn't write the setting" }, { status: 500 });
  await section("UpdatesSection");
  assert.equal(auto().hasAttribute("disabled"), false, "a copy that can't update itself can still be set, as before");
  await click(auto());
  await settle();
  assert.equal(sent("PUT", "/api/system/auto-update").length, 1);
  assert.equal(auto().getAttribute("aria-checked"), "false", "back where it was");
  assert.match(text(), /Couldn't write the setting/);
});

test("Usage stats: a load that fails says so, and keeps the row for the search", async () => {
  routes["GET /api/telemetry"] = () => Response.json({ error: "no" }, { status: 500 });
  await section("UsageStatsSection");
  assert.match(text(), /Couldn't load usage stats settings\./);
  assert.ok($("[data-setting='usage-stats.share']"));
});

// Settings › Connectors (issue #82, part 1), mounted for real in happy-dom with the gateway answered by the test:
// Executor set up from the page (Cloud and self-hosted, every way it can fail, Disconnect), the apps it exposes, the MCP
// servers that moved here, and the Connect apps dialog pointing at all of it when Executor isn't set up. Nothing here
// reaches a real Executor: the gateway is the test's `fetch`.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

const channels: MessageChannel[] = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://connectors.test/", width: 1440, height: 900 }));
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

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "connectors-entry",
      resolveId: (id) => (id.endsWith("virtual:connectors") ? "\0connectors" : undefined),
      load: (id) =>
        id === "\0connectors"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { ConnectorsSection } from ${JSON.stringify(`${src}components/kinbot/ConnectorsSection.tsx`)};
             export { ConnectApps } from ${JSON.stringify(`${src}components/ConnectApps.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { setLocale } from ${JSON.stringify(`${src}lib/i18n.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:connectors", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "connectors-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  createRoot,
  ConnectorsSection,
  ConnectApps,
  useApp,
  setLocale,
} = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

type Req = { url: string; method: string; body: Record<string, any> | undefined };
const reply = (status: number, body: unknown) => Response.json(body, { status });
let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
let requests: Req[];
let opened: string[];
/** What the gateway answers: Executor's setup, the apps it lists, the MCP servers. A test replaces any of it. */
let gateway: {
  settings: Record<string, unknown>;
  status: Record<string, unknown>;
  mcp: Record<string, unknown> | { error: string };
  copies: Record<string, unknown>;
  /** What PUT /api/executor/settings does: the settings it ends up with, or a refusal. */
  save: (body: Record<string, any>) => { status: number; body: Record<string, unknown> };
  /** What POST /api/executor/settings/detect finds. */
  detect: () => { status: number; body: Record<string, unknown> };
};

const NONE = {
  source: "none",
  backend: "cloud",
  configured: false,
  organization: null,
  url: null,
  hasToken: false,
  tokenHint: null,
  tokensUrl: "https://app.executor.sh/account/tokens",
};
const CONNECTED = {
  ...NONE,
  source: "app",
  configured: true,
  hasToken: true,
  organization: "acme-home",
  url: "https://app.executor.sh",
  tokenHint: "••••3f9a",
};
const account = (name: string, signIn = "saved") => ({ id: name, name, linked: true, signIn });
const exApp = (name: string, status: string, accounts = [account(`${name.toLowerCase()}@mail.test`)]) => ({
  id: `app_${name}`,
  slug: name.toLowerCase(),
  name,
  status,
  requirements: [{ id: "service", scope: "user", name: "Service", cardinality: "many", accounts }],
});
const STATUS = {
  configured: true,
  hasToken: true,
  backend: "cloud",
  backupAvailable: false,
  connections: [
    exApp("Gmail", "connected"),
    exApp("Notion", "needs-connection", [account("m@work.test", "reconnect")]),
    exApp("GitHub", "connected"),
  ],
};
const MCP = {
  supported: true,
  servers: {
    filesystem: { enabled: true, command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Docs"] },
    brave: { enabled: true, command: "uvx", args: ["brave-search"], env: { BRAVE_API_KEY: { stored: false } } },
    context7: { enabled: true, url: "https://mcp.context7.com/mcp" },
    parked: { enabled: false, command: "echo" },
  },
  projects: { "p-atlas": { context7: { enabled: false } } },
  gateway: { supported: true, servers: [{ name: "context7", signIn: "signed-out" }] },
};
const bot = (slug: string) => ({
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
});

const NO_COPIES = { found: false, inUse: false, bots: [], worktrees: 0, env: false };
beforeEach(() => {
  requests = [];
  opened = [];
  gateway = {
    settings: NONE,
    status: STATUS,
    mcp: MCP,
    copies: NO_COPIES,
    save: (body) => ({ status: 200, body: { ...CONNECTED, backend: body.backend, apps: 12 } }),
    detect: () => ({ status: 200, body: { organization: "acme-home" } }),
  };
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const req = { url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined };
    requests.push(req);
    if (url === "/api/executor/settings" && req.method === "GET") return reply(200, gateway.settings);
    if (url === "/api/executor/settings" && req.method === "PUT") {
      const answer = gateway.save(req.body!);
      if (answer.status === 200) gateway.settings = answer.body;
      return reply(answer.status, answer.body);
    }
    if (url === "/api/executor/settings" && req.method === "DELETE") return reply(200, (gateway.settings = NONE));
    if (url === "/api/executor/settings/detect") {
      const answer = gateway.detect();
      return reply(answer.status, answer.body);
    }
    if (url === "/api/executor/copies") return reply(200, gateway.copies);
    if (url === "/api/executor/copies/revoked") return reply(200, (gateway.copies = NO_COPIES));
    if (url === "/api/executor") return reply(200, gateway.status);
    if (url.startsWith("/api/mcp/servers/") && req.method === "PUT") return reply(200, { servers: {} });
    if (url === "/api/connectors/bots")
      return reply(200, { executor: { except: [] }, denied: false, codex: { unresolved: [] } });
    if (url === "/api/mcp/gateway/sign-out") return reply(200, { signedOut: true });
    if (url === "/api/oauth/start" && req.body?.onThisComputer === true)
      return reply(200, {
        id: "f1",
        server: req.body.server,
        state: "waiting",
        expiresAt: "2026-12-17T12:10:00.000Z",
        authorizationUrl: "https://auth.context7.test/authorize?client_id=k",
        returnAddress: { host: "127.0.0.1:3780", via: "this-computer", label: "this computer" },
        providerHost: "auth.context7.test",
        connectedAt: null,
        failure: null,
      });
    if (url === "/api/oauth/start")
      return reply(409, { error: "On this computer, sign in the usual way.", code: "local" });
    if (url === "/api/mcp") return "error" in gateway.mcp ? reply(500, gateway.mcp) : reply(200, gateway.mcp);
    return reply(503, { error: "Not part of this test" });
  }) as typeof fetch;
  window.open = ((url: string) => {
    opened.push(String(url));
    return null;
  }) as typeof window.open;
  window.happyDOM.setURL("http://connectors.test/");
  useApp.setState({
    settingsSection: "connectors",
    page: "settings",
    dialog: null,
    bots: { atlas: bot("atlas"), dev: bot("dev") },
    machines: [],
    threadData: {},
    threads: {},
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
  for (let round = 0; round < 4; round++)
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};
const mount = async (element = h(ConnectorsSection)) => {
  await act(async () => root.render(element));
  await settle();
};
const $ = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = document) =>
  scope.querySelector<T>(selector);
const $$ = <T extends HTMLElement = HTMLElement>(selector: string, scope: ParentNode = document) => [
  ...scope.querySelectorAll<T>(selector),
];
/** The words an element shows, in order, with a space between one element's text and the next (textContent joins them bare). */
function words(node: Node | null | undefined): string[] {
  if (!node) return [];
  if (node.nodeType === 3) return [node.textContent ?? ""];
  return [...node.childNodes].flatMap(words);
}
const text = (el: Element | null | undefined) => words(el).join(" ").replace(/\s+/g, " ").trim();
const labeled = <T extends Element = HTMLElement>(label: string) => $<T>(`[aria-label="${label}"]`);
const button = (name: string, scope: ParentNode = document) =>
  $$<HTMLButtonElement>("button", scope).find((el) => text(el) === name);
const click = async (el: Element | null | undefined) => {
  assert.ok(el, "the control exists");
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const type = async (el: HTMLElement | null | undefined, value: string) => {
  assert.ok(el, "the field exists");
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
const blur = async (el: HTMLElement | null | undefined) => {
  await act(async () => el!.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true })));
  await act(async () => (el as HTMLElement).blur());
  await settle();
};
const calls = (method: string, url: string) => requests.filter((req) => req.method === method && req.url === url);
const TOKEN = "exe_live_0123456789abcdefghij3f9a";

// ---------- first time: no Executor yet ----------

test("with no Executor the card is the set-up form: Cloud first, a Create a token button and a field to paste into", async () => {
  await mount();
  assert.match(text($("[data-executor-setup]")), /Connect Executor to use your apps/);
  const tabs = $$("[role=tab]").map((tab) => [text(tab), tab.getAttribute("aria-selected")]);
  assert.deepEqual(tabs, [
    ["Executor Cloud", "true"],
    ["Self-hosted", "false"],
  ]);
  assert.match(text($("[data-executor-setup]")), /Create a token in Executor \(Account › Tokens\)\. It's shown once\./);
  await click(button("Create a token"));
  assert.deepEqual(
    opened,
    ["https://app.executor.sh/account/tokens"],
    "the page where the token is made opens in a new tab",
  );
  const field = labeled<HTMLInputElement>("Executor token")!;
  assert.equal(field.type, "password", "the token is never drawn in the clear");
  assert.ok(button("Test & save")!.disabled, "nothing to test yet");
  assert.equal($$("[data-app]").length, 0);
});

test("pasting a token asks Executor who it is for, and Test & save sends that organization and then says what it found", async () => {
  await mount();
  const field = labeled<HTMLInputElement>("Executor token");
  await type(field, TOKEN);
  await blur(field);
  assert.equal(calls("POST", "/api/executor/settings/detect").length, 1);
  assert.deepEqual(calls("POST", "/api/executor/settings/detect")[0].body, { backend: "cloud", token: TOKEN });
  assert.match(text($("[data-executor-setup]")), /Organization acme-home, read from the token\./);
  assert.ok(!labeled("Organization"), "no organization field when the token said");
  await click(button("Test & save"));
  const [put] = calls("PUT", "/api/executor/settings");
  assert.deepEqual(put.body, { backend: "cloud", token: TOKEN, organization: "acme-home" });
  // The card is now the connection, with the state sheet's green line, and the token is nowhere on the page.
  assert.ok(!$("[data-executor-setup]"));
  assert.match(
    text($("[data-notice=good]")),
    /Connected to acme-home Executor Cloud · 12 apps available\. Your bots can use the ones you connect\./,
  );
  assert.match(
    text($("[data-executor-row]")),
    /Executor Cloud Organization acme-home · 2 apps connected acme-home · 2 apps All bots Connected Manage/,
  );
  assert.ok(!document.body.innerHTML.includes(TOKEN), "the token is not left in the page");
});

test("a token Executor refuses is told in plain words and keeps the form open", async () => {
  gateway.detect = () => ({ status: 200, body: { organization: null } });
  gateway.save = () => ({
    status: 422,
    body: {
      error: "Executor said it's invalid or expired. Create a new one and paste it again.",
      title: "That token didn't work",
      code: "invalid-token",
    },
  });
  await mount();
  await type(labeled("Executor token"), TOKEN);
  await click(button("Test & save"));
  const notice = $("[data-notice=bad]")!;
  assert.match(
    text(notice),
    /That token didn't work Executor said it's invalid or expired\. Create a new one and paste it again\./,
  );
  assert.ok($("[data-executor-setup]"), "still the form");
  assert.equal(labeled<HTMLInputElement>("Executor token")!.value, TOKEN, "what was pasted stays, so it can be fixed");
});

test("an Executor that isn't answering is amber, and asks nothing of the person but the address", async () => {
  gateway.save = () => ({
    status: 502,
    body: {
      error: "https://executor.home.lan didn't respond. Check the address, or that it's running.",
      title: "Executor isn't answering",
      code: "unreachable",
    },
  });
  await mount();
  await click($$("[role=tab]")[1]);
  assert.ok(labeled("Executor address"), "a self-hosted Executor asks for its address");
  await type(labeled("Executor address"), "https://executor.home.lan");
  await type(labeled("Executor token"), TOKEN);
  await click(button("Test & save"));
  assert.deepEqual(calls("PUT", "/api/executor/settings")[0].body, {
    backend: "self-hosted",
    token: TOKEN,
    url: "https://executor.home.lan",
  });
  assert.match(
    text($("[data-notice=warn]")),
    /Executor isn't answering https:\/\/executor\.home\.lan didn't respond\. Check the address, or that it's running\./,
  );
});

test("when the token doesn't say its organization, the field to type it appears and is sent", async () => {
  gateway.detect = () => ({ status: 200, body: { organization: null } });
  let first = true;
  gateway.save = (body) =>
    first
      ? ((first = false),
        {
          status: 422,
          body: {
            error:
              "Executor didn't say which organization this token is for. Type its name: the part after /org/ in its address.",
            title: "Which organization?",
            code: "needs-organization",
          },
        })
      : { status: 200, body: { ...CONNECTED, organization: body.organization, apps: 3 } };
  await mount();
  await type(labeled("Executor token"), TOKEN);
  await click(button("Test & save"));
  assert.match(text($("[data-notice=bad]")), /Which organization\?/);
  const organization = $<HTMLInputElement>("#executor-organization")!;
  assert.ok(organization, "now it asks");
  await type(organization, "acme-home");
  await click(button("Test & save"));
  assert.equal(calls("PUT", "/api/executor/settings")[1].body!.organization, "acme-home");
  assert.match(text($("[data-notice=good]")), /Connected to acme-home/);
});

test("a second Test & save can't start while the first is being checked", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/executor/settings" && init?.method === "PUT") {
      requests.push({ url, method: "PUT", body: JSON.parse(String(init.body)) });
      await held;
      return Response.json({ ...CONNECTED, apps: 1 });
    }
    return original(url, init);
  }) as typeof fetch;
  await mount();
  await type(labeled("Executor token"), TOKEN);
  await click(button("Checking…") ?? button("Test & save"));
  assert.ok(button("Checking…"), "the button says it is working");
  assert.match(text($("[data-notice=busy]")), /Checking the token…/);
  await click(button("Checking…"));
  assert.equal(calls("PUT", "/api/executor/settings").length, 1, "the second click did nothing");
  await act(async () => release());
  await settle();
  assert.ok($("[data-notice=good]"));
});

// ---------- connected ----------

test("connected: what needs you first, the apps that work as tiles with who they are signed in as, then the Executor card", async () => {
  gateway.settings = CONNECTED;
  await mount();
  assert.match(
    text($("[data-executor-row]")),
    /Executor Cloud Organization acme-home · 2 apps connected acme-home · 2 apps All bots Connected Manage/,
  );
  // An app whose sign-in ran out goes to the box on top, with its one button, and is not a tile.
  assert.deepEqual(
    $$("[data-app]").map((tile) => tile.dataset.app),
    ["app_Gmail", "app_GitHub"],
    "Executor's order, without the app that needs you",
  );
  const notion = $("[data-need='app:app_Notion']")!;
  assert.match(text(notion), /Notion Sign-in expired Sign in/);
  assert.match(text($("[data-app=app_Gmail]")), /Gmail gmail@mail\.test All bots/);
  assert.ok($("[data-connect-app]"));
  assert.ok(!$("[data-executor-setup]"));
  // Sign in opens Executor's own flow, on that app.
  await click(button("Sign in", notion));
  assert.ok($(".kin-modal, [role=dialog]"), "the Connect apps dialog opened");
});

test("an app tile opens Executor's own page for it, and no box shows when nothing needs you", async () => {
  gateway.settings = CONNECTED;
  gateway.status = { ...STATUS, connections: [exApp("Gmail", "connected")] };
  gateway.mcp = { ...MCP, servers: { filesystem: MCP.servers.filesystem }, gateway: { supported: true, servers: [] } };
  await mount();
  assert.ok(!$("[data-connectors-needs]"), "no box with nothing to do");
  await click(labeled("Gmail: gmail@mail.test"));
  assert.ok($(".kin-modal, [role=dialog]"), "the Connect apps dialog opened");
});

test("an Executor that rejects the saved token says so and doesn't call the apps connected", async () => {
  gateway.settings = CONNECTED;
  gateway.status = { ...STATUS, connections: [], error: "Executor rejected the server access token" };
  await mount();
  assert.match(text($("[data-executor-row]")), /Token rejected/);
  assert.match(
    text($("[data-notice=bad]")),
    /Executor said no Executor stopped accepting this token\. Replace it to keep using your apps\./,
  );
  assert.ok(!/apps connected/.test(text($("[data-executor-row]"))), "no count it can't back up");
  // It waits for the person, so it is in the box on top, with the button that fixes it.
  const need = $("[data-need='executor:token']")!;
  await click(button("Replace token", need));
  assert.match(text($("[data-executor-setup]")), /Replace the Executor token/);
});

test("Manage shows the end of the token, never the token, and Replace token opens the form again", async () => {
  gateway.settings = CONNECTED;
  await mount();
  await click(button("Manage"));
  assert.equal(text(labeled("Saved token, last four characters")), "••••3f9a");
  assert.ok(!document.body.innerHTML.includes(TOKEN));
  await click(button("Replace token"));
  assert.match(text($("[data-executor-setup]")), /Replace the Executor token/);
  assert.ok(button("Cancel"));
  await click(button("Cancel"));
  assert.ok(!$("[data-executor-setup]"));
});

test("Disconnect asks first, then removes the saved token and the card is the form again", async () => {
  gateway.settings = CONNECTED;
  await mount();
  await click(button("Manage"));
  await click(button("Disconnect"));
  assert.match(
    text($("[role=group][aria-label='Disconnect Executor']")),
    /Bots lose their apps until you connect Executor again, and Kinbot forgets the token\./,
  );
  assert.equal(calls("DELETE", "/api/executor/settings").length, 0, "nothing is removed by the first click");
  await click(button("Disconnect", $("[role=group][aria-label='Disconnect Executor']")!));
  assert.equal(calls("DELETE", "/api/executor/settings").length, 1);
  assert.match(text($("[data-executor-setup]")), /Connect Executor to use your apps/);
});

test("a setup that comes from .env can be replaced here but not disconnected, and says where it is set", async () => {
  gateway.settings = { ...CONNECTED, source: "env", tokenHint: null };
  await mount();
  await click(button("Manage"));
  assert.match(text($("[data-executor-manage]")), /Set in your \.env file\. Remove it there to disconnect\./);
  assert.ok(!button("Disconnect"), "there is nothing saved here to remove");
  assert.ok(button("Use another token"));
});

test("loading shows rows in the shape of the real ones, and a failure to load offers Try again", async () => {
  gateway.settings = CONNECTED;
  globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
  await mount();
  assert.ok($("[aria-label='Loading apps']"), "a skeleton while Executor's setup loads");
  assert.ok($("[aria-label='Loading tools']"), "and one for the tools");
  await act(async () => root.render(null));
  globalThis.fetch = (async () => Response.json({ error: "x" }, { status: 500 })) as typeof fetch;
  await mount();
  assert.match(text($("[role=alert]")), /Couldn't load Executor/);
  assert.ok(button("Try again"));
});

// ---------- MCP servers ----------

test("the tools: where they run, which bots use each and the state; what needs you is in the box on top", async () => {
  await mount();
  // brave has no key and context7 wants a sign-in: both are in the box, and keep their rows to be edited or removed.
  assert.deepEqual(
    $$("[data-mcp]").map((row) => row.dataset.mcp),
    ["brave", "context7", "filesystem", "parked"],
  );
  assert.deepEqual(
    $$("[data-need]").map((need) => need.dataset.need),
    ["mcp:brave", "mcp:context7"],
  );
  assert.match(text($("[data-need='mcp:brave']")), /brave BRAVE_API_KEY is missing Add the key/);
  assert.match(text($("[data-need='mcp:context7']")), /context7 Needs sign-in Sign in/);
  const by = (name: string) => $(`[data-mcp=${name}]`)!;
  assert.match(text(by("filesystem")), /filesystem On this computer .*All bots.*Ready/);
  assert.equal(by("filesystem").dataset.status, "ready");
  assert.equal(by("parked").dataset.status, "off");
  assert.equal(by("filesystem").querySelector("[data-tone]")!.getAttribute("data-tone"), "good");
  assert.match(text($("[data-setting='connectors.mcp']")), /Programs that give bots new abilities\./);
  assert.ok(button("Add"));
  assert.ok(labeled("Search your tools"));
});

test("a tool shows its MCP command only when its row is opened, with Edit and Remove", async () => {
  await mount();
  const row = $("[data-mcp=filesystem]")!;
  assert.ok(!$("[data-mcp-command]", row), "the technical part is closed");
  assert.ok(!text(row).includes("server-filesystem"), "no command in the closed row");
  await click($("button[aria-expanded]", row));
  assert.equal($("button[aria-expanded]", row)!.getAttribute("aria-expanded"), "true");
  assert.equal(text($("[data-mcp-command]", row)), "npx -y @modelcontextprotocol/server-filesystem ~/Docs");
  assert.match(text(row), /MCP command/);
  assert.ok(button("Edit", row) && button("Remove", row));
  // A web address is an MCP address.
  await type(labeled("Search your tools"), "context7");
  await click($("[data-mcp=context7] button[aria-expanded]"));
  assert.match(text($("[data-mcp=context7]")), /MCP address https:\/\/mcp\.context7\.com\/mcp/);
  // Edit opens the editor that was always there.
  await click(button("Edit", $("[data-mcp=context7]")!));
  assert.ok($("[role=dialog], .kin-modal"), "the editor opens");
});

test("Remove asks first and then takes the tool out through T3's route", async () => {
  let gone = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/mcp/servers/filesystem" && init?.method === "DELETE") {
      gone++;
      return Response.json({ servers: {} });
    }
    return original(url, init);
  }) as typeof fetch;
  await mount();
  const row = () => $("[data-mcp=filesystem]")!;
  await click($("button[aria-expanded]", row()));
  await click(button("Remove", row()));
  assert.match(text($("[role=group]", row())), /Remove filesystem\? Bots lose it when their next session starts\./);
  assert.equal(gone, 0, "the first click takes nothing out");
  await click(button("Keep", row()));
  assert.ok(!$("[role=group]", row()));
  await click(button("Remove", row()));
  await click(button("Remove", $("[role=group]", row())!));
  assert.equal(gone, 1);
});

test("a question left open on a row doesn't wait for it: closing and opening the row starts over", async () => {
  await mount();
  const row = () => $("[data-mcp=filesystem]")!;
  await click($("button[aria-expanded]", row()));
  await click(button("Remove", row()));
  await click($("button[aria-expanded]", row()));
  await click($("button[aria-expanded]", row()));
  assert.ok(!$("[role=group]", row()), "no Remove? left over");
});

const items = () => $$("[role=menuitem]");
const key = async (name: string) => {
  await act(
    async () =>
      void document.activeElement!.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true })),
  );
  await settle();
};

test("the phone's + menu: the arrows move, Escape closes it and gives the focus back", async () => {
  await mount();
  const plus = $("[data-add-connector] button")!;
  await click(plus);
  assert.ok(document.activeElement === items()[0], "the first thing has the focus");
  await key("ArrowDown");
  assert.ok(document.activeElement === items()[1]);
  await key("ArrowDown");
  assert.ok(document.activeElement === items()[0], "it goes round");
  await key("Escape");
  assert.equal(items().length, 0);
  assert.ok(document.activeElement === plus);
});

test("searching the tools narrows the list by name and by command, and finds the ones in the box too", async () => {
  await mount();
  const search = labeled<HTMLInputElement>("Search your tools");
  assert.equal(search!.placeholder, "Search 4 tools");
  await type(search, "context7");
  assert.deepEqual(
    $$("[data-mcp]").map((row) => row.dataset.mcp),
    ["context7"],
  );
  await type(search, "uvx");
  assert.deepEqual(
    $$("[data-mcp]").map((row) => row.dataset.mcp),
    ["brave"],
  );
  await type(search, "nothing like it");
  assert.match(text($("[role=status]")), /No tool matches “nothing like it”\./);
});

test("with no tools the section offers four ways to add one, the easiest first, and each opens something", async () => {
  gateway.mcp = { ...MCP, servers: {}, projects: {} };
  await mount();
  assert.deepEqual(
    $$("[data-mcp-empty] [data-way]").map((el) => el.dataset.way),
    ["import", "popular", "paste", "hand"],
  );
  await click($("[data-mcp-empty] [data-way=hand]"));
  assert.ok($("[role=dialog], .kin-modal"), "the editor opens");
  assert.ok(!$("[data-add-dialog]"));
});

test("a server list that can't load says so in the section, and the apps above it still show", async () => {
  gateway.settings = CONNECTED;
  gateway.mcp = { error: "T3 isn't answering" };
  await mount();
  assert.match(text($("[data-setting='connectors.mcp']")), /T3 isn't answering/);
  assert.ok($("[data-app]"), "the apps do not wait for the servers");
});

// ---------- Connect apps points here ----------

test("Connect apps with no Executor says where to set it up, with a button that goes there", async () => {
  gateway.status = { configured: false, hasToken: false, backend: "cloud", backupAvailable: false, connections: [] };
  let closed = 0;
  useApp.setState({ settingsSection: null, page: null });
  await mount(h(ConnectApps, { onClose: () => closed++ }));
  const dialog = $("[role=dialog]") ?? document.body;
  assert.match(text(dialog), /Set up Executor in Settings › Connectors/);
  assert.ok(!/aren't set up yet/.test(text(dialog)), "no more empty list");
  await click(button("Open Connectors"));
  assert.equal(closed, 1, "the dialog closes");
  assert.equal(useApp.getState().page, "settings");
  assert.equal(useApp.getState().settingsSection, "connectors");
});

// ---------- the phone ----------

test("on a phone the Add a connector bar offers an app or an MCP server, and the Executor row is one tap", async () => {
  gateway.settings = CONNECTED;
  await mount();
  const bar = $("[data-add-connector]")!;
  assert.ok(!$("[role=menu]"), "closed until it is tapped");
  await click($("button[aria-label='Add a connector']", bar));
  assert.deepEqual(
    $$("[role=menuitem]").map((item) => text(item)),
    ["Connect an app", "Add a tool"],
  );
  await click($$("[role=menuitem]")[1]);
  assert.ok(!$("[role=menu]"), "the menu closes");
  assert.ok($("[role=dialog], .kin-modal"), "the new-server editor opens");
  // The whole left of the Executor row opens Manage.
  await act(async () => root.render(null));
  await mount();
  await click(labeled("Executor Cloud: manage"));
  assert.equal(text(labeled("Saved token, last four characters")), "••••3f9a");
  assert.match(text($("[data-executor-row]")), /acme-home · 2 apps/, "the phone's shorter line is there too");
});

// ---------- what the old MCP pane did on each row ----------

test("each server row has its switch, saved through T3's route with the server as it is", async () => {
  await mount();
  const row = $("[data-mcp=filesystem]")!;
  await click($("button[aria-expanded]", row));
  const toggle = $<HTMLElement>("[role=switch]", row)!;
  assert.equal(toggle.getAttribute("aria-label"), "filesystem on or off");
  assert.equal(toggle.getAttribute("aria-checked"), "true");
  await click(toggle);
  const [put] = calls("PUT", "/api/mcp/servers/filesystem");
  assert.deepEqual(put.body, {
    enabled: false,
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "~/Docs"],
    env: {},
  });
  assert.ok(calls("GET", "/api/mcp").length >= 2, "the list is read again after the change");
});

test("a server the MCP Gateway holds a sign-in for offers Sign out, and signing out asks the gateway", async () => {
  gateway.mcp = { ...MCP, gateway: { supported: true, servers: [{ name: "context7", signIn: "signed-in" }] } };
  await mount();
  assert.match(text($("[data-mcp=context7]")), /Signed in/);
  await click($("[data-mcp=filesystem] button[aria-expanded]"));
  assert.equal(
    $$("button", $("[data-mcp=filesystem]")!).filter((el) => /Sign out/.test(text(el))).length,
    0,
    "only a server with a sign-in has it",
  );
  await click($("[data-mcp=context7] button[aria-expanded]"));
  await click(labeled("Sign out of context7"));
  assert.deepEqual(calls("POST", "/api/mcp/gateway/sign-out")[0].body, { name: "context7" });
});

test("a server that differs for some bots says so beside its name, as the old pane did", async () => {
  // MCP has context7 on, and Atlas's own switch off; it is signed in here, so it is in the list.
  gateway.mcp = { ...MCP, gateway: { supported: true, servers: [{ name: "context7", signIn: "signed-in" }] } };
  await mount();
  assert.equal(text($("[data-mcp=context7] [data-exception]")), "Off for Atlas");
  assert.ok(!$("[data-mcp=filesystem] [data-exception]"), "a server that is the same for every bot has no label");
});

// ---------- what the page tells about the token ----------

test("the page says plainly that Kinbot holds the token for the bots, and to make it for one organization", async () => {
  await mount();
  assert.match(
    text($("[data-executor-setup]")),
    /Make it for one organization, not Full account: Kinbot uses it to reach your apps for your bots, and bots never see it\./,
  );
  await click($$("[role=tab]")[1]);
  assert.match(
    text($("[data-executor-setup]")),
    /Kinbot uses this token to reach your apps for your bots; bots never see it\. Create one for a single organization, not Full account\./,
  );
  assert.ok(!/out of reach of your bots/.test(text($("[data-executor-setup]"))), "the old, untrue sentence is gone");
});

test("Disconnect says to revoke the token in Executor, that running chats lose their apps at once, and that .env applies again", async () => {
  gateway.settings = CONNECTED;
  await mount();
  await click(button("Manage"));
  await click(button("Disconnect"));
  const disconnectText = text($("[role=group][aria-label='Disconnect Executor']"));
  assert.match(disconnectText, /Revoke it in Executor too \(app\.executor\.sh\/account\/tokens\)/);
  assert.match(disconnectText, /A chat that is running loses its apps at once, with no restart\./);
  assert.match(disconnectText, /If your \.env has EXECUTOR_\* settings, they apply again\./);
});

test("detect asks with the pasted value, not the one the page last drew", async () => {
  await mount();
  const field = labeled<HTMLInputElement>("Executor token")!;
  // A paste fires before React re-renders: the field still draws an older token.
  await type(field, "exe_live_older_value_000000aaaa");
  const before = calls("POST", "/api/executor/settings/detect").length;
  const event = new window.Event("paste", { bubbles: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: () => TOKEN } });
  await act(async () => void field.dispatchEvent(event));
  await settle();
  const detects = calls("POST", "/api/executor/settings/detect");
  assert.equal(detects.length, before + 1);
  assert.equal(detects.at(-1)!.body!.token, TOKEN);
});

test("an organization Executor named that Kinbot can't use asks for the name", async () => {
  gateway.detect = () => ({
    status: 422,
    body: {
      error:
        "Executor's answer for this token's organization wasn't one Kinbot can use. Type its name: the part after /org/ in its address.",
      title: "Which organization?",
      code: "needs-organization",
    },
  });
  await mount();
  const field = labeled<HTMLInputElement>("Executor token");
  await type(field, TOKEN);
  await blur(field);
  assert.match(text($("[data-notice=bad]")), /Which organization\?/);
  assert.ok($("#executor-organization"), "the field to type it is there");
});

// ---------- the needs box, and the words ----------

test("a tool without its key waits in the box with 'Add the key', which opens the editor; a sign-in opens its dialog", async () => {
  gateway.settings = CONNECTED;
  await mount();
  const brave = $("[data-need='mcp:brave']")!;
  assert.match(text(brave), /BRAVE_API_KEY is missing/);
  await click(button("Add the key", brave));
  assert.ok($("[role=dialog], .kin-modal"), "the editor opens on the tool, to give it its key");
  assert.match(text($("[data-connectors-needs]")), /^Needs you 3/, "the apps and the tools waiting, counted together");
});

test("in Portuguese the page uses the glossary's words: Conectores, Aplicativos, Ferramentas, and MCP only when a row is open", async () => {
  gateway.settings = CONNECTED;
  setLocale("pt-BR");
  try {
    await mount();
    assert.match(text($("[data-connectors-needs]")), /^Precisa de você 3/);
    assert.match(text($("[data-need='app:app_Notion']")), /Notion O login venceu Entrar/);
    assert.match(
      text($("[data-setting='connectors.apps']")),
      /Aplicativos Suas contas\. Os bots usam, mas nunca veem sua senha\./,
    );
    assert.match(
      text($("[data-setting='connectors.mcp']")),
      /Ferramentas Programas que dão novas capacidades aos bots\./,
    );
    const row = $("[data-mcp=filesystem]")!;
    assert.match(text(row), /filesystem Neste computador .*Todos os bots.*Pronta/);
    assert.ok(!/MCP/.test(text(row)), "MCP is the technical name: it shows only when the row is opened");
    await click($("button[aria-expanded]", row));
    assert.match(text(row), /Comando MCP/);
    assert.ok(button("Remover", row) && button("Editar", row));
  } finally {
    setLocale("en");
  }
});

test("the page's CSS moves with the motion tokens and has the phone's 44 px targets", async () => {
  const { readFile } = await import("node:fs/promises");
  const css = await readFile(`${src}connectors.css`, "utf8");
  assert.ok(
    !/\b\d+m?s\b\s*(ease|linear|cubic)/.test(css.replace(/animation-delay: \d+ms/g, "")),
    "no duration written by hand",
  );
  assert.match(css, /transition:[^;]*var\(--motion-fast\)/);
  const phone = css.slice(css.indexOf("@media (max-width: 760px)"));
  assert.match(phone, /min-height: 44px/);
  assert.match(phone, /min-height: 60px/);
  assert.ok(!/animation:[^;]*infinite/.test(css), "nothing loops");
});

// ---------- old copies of the token (#174) ----------

const notice = () => text($("[data-executor-copies]"));

test("old copies of the token are said, with where they are, until the person says it was revoked", async () => {
  gateway.settings = CONNECTED;
  gateway.copies = { found: true, inUse: false, bots: ["atlas", "dev"], worktrees: 2, env: true };
  await mount();
  assert.match(notice(), /the saved history of .+ and .+, 2 old copies of projects, and your \.env file/);
  assert.match(notice(), /Revoke the old token in Executor \(app\.executor\.sh\/account\/tokens\)/);
  await click(button("Open Executor's tokens"));
  assert.deepEqual(opened, ["https://app.executor.sh/account/tokens"]);
  await click(button("I revoked it"));
  assert.equal(calls("POST", "/api/executor/copies/revoked").length, 1);
  assert.equal(notice(), "");
});

test("when a copy is the token in use, it is replaced first", async () => {
  gateway.settings = CONNECTED;
  gateway.copies = { found: true, inUse: true, bots: ["atlas"], worktrees: 0, env: false };
  await mount();
  assert.match(text($("[data-executor-copies]")), /It's the token you use now\./);
  assert.equal(button("I revoked it"), undefined);
  await click(button("Replace token", $("[data-executor-copies]")!));
  assert.match(text($("[data-executor-setup]")), /Replace the Executor token/);
});

test("with no copies nothing is said", async () => {
  gateway.settings = CONNECTED;
  await mount();
  assert.equal(calls("GET", "/api/executor/copies").length, 1);
  assert.equal(text($("[data-executor-copies]")), "");
});

test("on the computer, Sign in for an app T3's gateway can't sign in opens Kinbot's own sign-in, back to this computer", async () => {
  await mount();
  await click(button("Sign in", $("[data-need='mcp:context7']")!));
  assert.deepEqual(calls("POST", "/api/oauth/start")[0]?.body, { server: "context7", onThisComputer: true });
  assert.equal(calls("POST", "/api/mcp/gateway/start").length, 0, "T3's gateway sign-in isn't asked first");
  const sheet = $("[data-return]");
  assert.ok(sheet, "the sheet shows where the sign-in comes back to");
  assert.match(text(sheet), /Comes back to this computer 127\.0\.0\.1:3780 · this computer/);
  assert.ok(!/saving the MCP server/.test(document.body.textContent ?? ""));
});

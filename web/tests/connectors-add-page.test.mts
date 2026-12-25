// Adding connectors (issue #82, part 2), mounted for real in happy-dom with the gateway answered by the test: the add dialog's four
// ways in (Import, Popular, Paste JSON, By hand), the choice of bots on a server and on Executor, and the first-time state.
// Nothing here reaches a real MCP server, Executor or any other AI app's files: the gateway is the test's `fetch`.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";
/** A fake key built at run time, so no key-shaped text sits in the source (push protection reads it as a real one). */
const joined = (...parts: string[]) => parts.join("");

const channels: MessageChannel[] = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://connectors-add.test/", width: 1440, height: 900 }));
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
      name: "connectors-add-entry",
      resolveId: (id) => (id.endsWith("virtual:connectors-add") ? "\0connectors-add" : undefined),
      load: (id) =>
        id === "\0connectors-add"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { ConnectorsSection } from ${JSON.stringify(`${src}components/kinbot/ConnectorsSection.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:connectors-add", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "connectors-add-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const { createElement: h, act, createRoot, ConnectorsSection, useApp } = await import(pathToFileURL(testEntry).href);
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

const v = (name: string, secret = false, value: string | null = secret ? null : "x") => ({
  name,
  secret,
  reference: false,
  missing: false,
  value,
});
const found = (key: string, name: string, summary: string, extra: Record<string, unknown> = {}) => ({
  key,
  name,
  original: name,
  transport: summary.startsWith("http") ? "http" : "stdio",
  summary,
  disabled: false,
  warnings: [],
  variables: [],
  argSecrets: [],
  risks: [],
  fingerprint: `fp-${key}`,
  existing: null,
  ...extra,
});
const SOURCES = () => [
  {
    id: "claude-code",
    label: "Claude Code",
    shown: "~/.claude.json",
    found: true,
    servers: [
      found("claude-code||filesystem", "filesystem", "npx -y @modelcontextprotocol/server-filesystem ~/Docs"),
      found("claude-code||brave-search", "brave-search", "npx -y @brave/brave-search-mcp-server", {
        variables: [v("BRAVE_API_KEY", true)],
      }),
      found("claude-code||sentry", "sentry", "https://mcp.sentry.example.invalid/mcp"),
      found("claude-code||context7", "context7", "https://mcp.context7.example.invalid/mcp", { existing: "same" }),
    ],
  },
  {
    id: "codex",
    label: "Codex",
    shown: "~/.codex/config.toml",
    found: true,
    servers: [
      found("codex|postgres", "postgres", "uvx postgres-mcp --access-mode=restricted", {
        variables: [v("DATABASE_URI", true)],
      }),
      found("codex|playwright", "playwright", "npx @playwright/mcp@latest", { existing: "same" }),
    ],
  },
  {
    id: "claude-desktop",
    label: "Claude Desktop",
    shown: "claude_desktop_config.json",
    found: true,
    servers: [found("claude-desktop||memory", "memory", "npx -y @modelcontextprotocol/server-memory")],
  },
  { id: "cursor", label: "Cursor", shown: "~/.cursor/mcp.json", found: false, servers: [] },
];
const SERVER = { enabled: true, command: "npx", args: ["-y", "pkg"], env: {} };
const CONNECTED = {
  source: "app",
  backend: "cloud",
  configured: true,
  hasToken: true,
  organization: "acme-home",
  url: "https://app.executor.sh",
  tokenHint: "••••3f9a",
  tokensUrl: "https://app.executor.sh/account/tokens",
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

/** What the gateway holds, and how it answers. A test changes any of it. */
let gw: {
  sources: unknown;
  servers: Record<string, any>;
  projects: Record<string, Record<string, any>>;
  results: (items: any[]) => any[];
  verify: (name: string, input: any) => { status: number; body: Record<string, unknown> };
  except: string[];
  unresolved: { name: string; command: string; reason?: string }[];
  unavailable?: string;
  denied?: boolean;
  /** What the probe says about an address (by URL); an address with no entry is open. */
  probes: Record<string, unknown>;
  /** T3 has the Labs MCP Gateway, so a server can be signed in before a chat uses it. */
  gateway: boolean;
  /** The list answers with an error, or the per-bot switches are refused. */
  failList: boolean;
  /** The request comes from another device: the gateway refuses Import. */
  remoteDevice: boolean;
  failProjects: boolean;
  signedIn: Set<string>;
  settings: Record<string, unknown>;
};

const gatewayView = () => ({
  supported: true,
  enabled: true,
  servers: Object.keys(gw.servers).map((name) => ({
    name,
    signIn: gw.signedIn.has(name) ? "signed-in" : "signed-out",
  })),
});

const viewOf = (input: any) => ({
  enabled: input.enabled !== false,
  ...(input.command !== undefined
    ? {
        command: input.command,
        args: input.args ?? [],
        env: Object.fromEntries(
          Object.entries(input.env ?? {}).map(([k, x]: [string, any]) => [
            k,
            typeof x === "string" ? x : { stored: true },
          ]),
        ),
      }
    : { url: input.url, headers: {} }),
});

beforeEach(() => {
  requests = [];
  gw = {
    sources: SOURCES(),
    servers: { github: { enabled: true, url: "https://api.github.example.invalid/mcp/", headers: {} } },
    projects: {},
    results: (items) =>
      items.map((item) => ({
        key: item.key,
        ok: true,
        name: item.key.split("|").at(-1),
        leftOut: item.key.includes("brave") && !item.copySecrets ? ["BRAVE_API_KEY"] : [],
        enabled: true,
      })),
    verify: () => ({
      status: 200,
      body: { supported: true, skipped: false, status: "ok", transport: "stdio", toolCount: 3 },
    }),
    except: [],
    unresolved: [],
    probes: {},
    gateway: true,
    failList: false,
    remoteDevice: false,
    failProjects: false,
    signedIn: new Set(),
    settings: CONNECTED,
  };
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const req = { url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined };
    requests.push(req);
    const path = url.split("?")[0];
    if (path === "/api/executor/settings") return reply(200, gw.settings);
    if (path === "/api/executor")
      return reply(200, {
        configured: true,
        hasToken: true,
        backend: "cloud",
        backupAvailable: false,
        connections: [],
      });
    if (path === "/api/mcp" && req.method === "GET" && gw.failList)
      return reply(502, { error: "Kinbot's engine isn't answering." });
    if (path === "/api/mcp" && req.method === "GET")
      return reply(200, {
        supported: true,
        servers: gw.servers,
        projects: gw.projects,
        ...(gw.gateway ? { gateway: gatewayView() } : {}),
      });
    if (path === "/api/mcp/probe") return reply(200, gw.probes[req.body!.url] ?? { status: "open" });
    if (path === "/api/mcp/gateway" && req.method === "GET")
      return gw.gateway ? reply(200, gatewayView()) : reply(502, { error: "no" });
    // (#72) On the computer Kinbot runs on, the gateway says T3's own sign-in does it (the phone's sheet is for remote access).
    if (path === "/api/oauth/start")
      return reply(409, { error: "On this computer, sign in the usual way.", code: "local" });
    if (path === "/api/oauth/needs") return reply(200, { servers: [], signedIn: [] });
    if (path === "/api/mcp/gateway/start")
      return reply(200, {
        authorizationUrl: `https://auth.example.invalid/authorize?server=${req.body!.name}`,
        signedInAt: null,
      });
    if (path === "/api/mcp/gateway/complete") {
      if (!String(req.body!.callbackUrl).includes("code="))
        return reply(502, { error: `Couldn't finish the sign-in to ${req.body!.name}.` });
      gw.signedIn.add(req.body!.name);
      return reply(200, { signedInAt: "2026-01-01T12:00:00.000Z" });
    }
    if (path === "/api/mcp/import/sources" && gw.remoteDevice)
      return reply(403, {
        error: "Import works on the computer where Kinbot runs. Open Kinbot there to import your other apps' servers.",
      });
    if (path === "/api/mcp/import/sources")
      return reply(200, { sources: gw.sources, ...(gw.unavailable ? { unavailable: gw.unavailable } : {}) });
    if (path === "/api/mcp/import" && req.method === "POST") {
      const results = gw.results(req.body!.items);
      for (const result of results) if (result.ok) gw.servers[result.name] = { ...SERVER, enabled: result.enabled };
      return reply(200, { results });
    }
    if (path === "/api/mcp/verify") {
      const answer = gw.verify(req.body!.name, req.body!.input);
      return reply(answer.status, answer.body);
    }
    const server = /^\/api\/mcp\/servers\/([^/]+)$/.exec(path);
    if (server && req.method === "PUT") {
      gw.servers[server[1]] = viewOf(req.body);
      return reply(200, { servers: gw.servers });
    }
    const project = /^\/api\/mcp\/projects\/([^/]+)\/servers\/([^/]+)$/.exec(path);
    if (project) {
      const [, projectId, name] = project;
      if (gw.failProjects) return reply(502, { error: "T3 Code didn't save that switch." });
      gw.projects[projectId] ??= {};
      if (req.method === "PUT") gw.projects[projectId][name] = req.body;
      else delete gw.projects[projectId][name];
      return reply(200, { servers: gw.servers });
    }
    if (path === "/api/connectors/bots" && req.method === "GET")
      return reply(200, {
        executor: { except: gw.except },
        denied: gw.denied === true,
        codex: { unresolved: gw.unresolved },
      });
    if (path === "/api/connectors/executor-bots" && req.method === "PUT") {
      gw.except = req.body!.except;
      return reply(200, { executor: { except: gw.except } });
    }
    return reply(503, { error: "Not part of this test" });
  }) as typeof fetch;
  window.open = (() => null) as typeof window.open;
  window.happyDOM.setURL("http://connectors-add.test/");
  useApp.setState({
    settingsSection: "connectors",
    page: "settings",
    dialog: null,
    bots: { atlas: bot("atlas"), dev: bot("dev"), beta: bot("beta") },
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
  for (let round = 0; round < 5; round++)
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};
const mount = async () => {
  await act(async () => root.render(h(ConnectorsSection)));
  await settle();
};
const $ = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = document) =>
  scope.querySelector<T>(selector);
const $$ = <T extends HTMLElement = HTMLElement>(selector: string, scope: ParentNode = document) => [
  ...scope.querySelectorAll<T>(selector),
];
function words(node: Node | null | undefined): string[] {
  if (!node) return [];
  if (node.nodeType === 3) return [node.textContent ?? ""];
  return [...node.childNodes].flatMap(words);
}
const text = (el: Element | null | undefined) => words(el).join(" ").replace(/\s+/g, " ").trim();
const labeled = <T extends Element = HTMLElement>(label: string, scope: ParentNode = document) =>
  $<T>(`[aria-label="${label}"]`, scope);
const button = (name: string, scope: ParentNode = document) =>
  $$<HTMLButtonElement>("button", scope).find((el) => text(el) === name);
const click = async (el: Element | null | undefined) => {
  assert.ok(el, "the control exists");
  await act(async () => (el as HTMLElement).click());
  await settle();
};
const type = async (el: HTMLElement | null | undefined, value: string) => {
  assert.ok(el, "the field exists");
  const prototype =
    el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
const calls = (method: string, url: string) =>
  requests.filter((req) => req.method === method && req.url.split("?")[0] === url);
const dialog = () => $("[data-add-dialog]")!;
/** The dialog's own four tabs: the first tab list, since the choice of bots has one too. */
const tabs = () => $$("[role=tab]", $$("[role=tablist]", dialog())[0]);
const tab = (name: string) => tabs().find((el) => text(el) === name);
/** The choice of bots: the switch for everyone, and one switch for each bot's row. */
const allSwitch = (choice: ParentNode) => $<HTMLElement>(".kin-cx-botall [role=switch]", choice)!;
const botSwitch = (slug: string, choice: ParentNode) => $<HTMLElement>(`[data-bot=${slug}] [role=switch]`, choice)!;
const openAdd = async (name = "Import") => {
  await click(button("Add"));
  assert.ok(dialog(), "the add dialog is open");
  if (name !== "Import") await click(tab(name));
};

// ---------- the dialog ----------

test("Add MCP server opens one dialog with four ways in, and By hand is the editor that was always there", async () => {
  await mount();
  await openAdd();
  assert.deepEqual(
    tabs().map((el) => [text(el), el.getAttribute("aria-selected")]),
    [
      ["Import", "true"],
      ["Popular", "false"],
      ["Paste JSON", "false"],
      ["By hand", "false"],
    ],
  );
  assert.equal(text($(".bot-modal-title")), "Add a tool");
  await click(tab("By hand"));
  assert.ok(!$("[data-add-dialog]"), "the add dialog gives way to the editor");
  assert.ok(labeled("Server type") || $("form"), "the editor is open");
  assert.equal(calls("PUT", "/api/mcp/servers/x").length, 0);
});

test("the phone's Add a connector bar opens the same dialog", async () => {
  await mount();
  await click($("button[aria-label='Add a connector']", $("[data-add-connector]")!));
  await click($$("[role=menuitem]")[1]);
  assert.ok(dialog());
});

// ---------- Import ----------

test("Import lists what other AI apps hold, grouped by where it was found, with keys masked and what is already added marked", async () => {
  await mount();
  await openAdd();
  const groups = $$("section[aria-label]", dialog());
  assert.deepEqual(
    groups.map((group) => [group.getAttribute("aria-label"), text($("h4", group))]),
    [
      ["Claude Code", "Claude Code ~/.claude.json"],
      ["Codex", "Codex ~/.codex/config.toml"],
      ["Claude Desktop", "Claude Desktop claude_desktop_config.json"],
    ],
  );
  assert.ok(
    !$$("section", dialog()).some((group) => /Cursor/.test(text(group))),
    "a tool that isn't there isn't listed",
  );
  const brave = $("[data-server='claude-code||brave-search']")!;
  assert.match(
    text(brave),
    /brave-search Runs npx -y @brave\/brave-search-mcp-server BRAVE_API_KEY •{8} \(a key, not shown\)/,
    "the whole command, and the key only as a mask",
  );
  const same = $("[data-server='claude-code||context7']")!;
  assert.match(text(same), /Already added/);
  assert.ok($<HTMLInputElement>("input[type=checkbox]", same)!.disabled);
  assert.equal(button("Import 5 tools")!.disabled, false, "everything new is ticked");
  assert.ok(!dialog().innerHTML.includes("s3cret"), "no secret value on the page");
});

test("an import copies a key only for the server whose key was turned on, and says what the rest lack", async () => {
  await mount();
  await openAdd();
  await click(labeled("Import sentry"));
  assert.ok(button("Import 4 tools"));
  assert.equal(
    $<HTMLButtonElement>("[data-server='codex|postgres'] button[aria-pressed]")!.getAttribute("aria-pressed"),
    "false",
    "nothing secret moves unless asked",
  );
  await click(labeled("Copy the key of postgres too"));
  assert.equal(labeled("Copy the key of postgres too")!.getAttribute("aria-pressed"), "true");
  assert.match(text(dialog()), /The keys you chose go to the tools' secret store/);
  await click(button("Import 4 tools"));
  const [run] = calls("POST", "/api/mcp/import");
  assert.deepEqual(run.body!.items, [
    { key: "claude-code||filesystem", fingerprint: "fp-claude-code||filesystem", copySecrets: false },
    { key: "claude-code||brave-search", fingerprint: "fp-claude-code||brave-search", copySecrets: false },
    { key: "codex|postgres", fingerprint: "fp-codex|postgres", copySecrets: true },
    { key: "claude-desktop||memory", fingerprint: "fp-claude-desktop||memory", copySecrets: false },
  ]);
  // Then each is started, with what T3 holds, and the answer is in words.
  assert.deepEqual(
    calls("POST", "/api/mcp/verify").map((req) => req.body!.name),
    ["filesystem", "brave-search", "postgres", "memory"],
  );
  assert.equal($$("[data-outcome=works]").length, 4);
  assert.match(text($("[data-outcome]", dialog())), /filesystem Works · 3 tools/);
  assert.match(
    text($$("[data-outcome]")[1]!),
    /brave-search .*Add BRAVE_API_KEY in its settings: the key wasn't copied/,
  );
  await click(button("Done"));
  assert.ok(!$("[data-add-dialog]"));
});

test("an import that fails for one server says why, and nothing else is lost", async () => {
  gw.results = (items) =>
    items.map((item, index) =>
      index === 0
        ? { key: item.key, ok: false, error: "Names use lowercase letters, digits, - and _, and start with a letter." }
        : { key: item.key, ok: true, name: item.key.split("|").at(-1), leftOut: [], enabled: true },
    );
  await mount();
  await openAdd();
  await click(button("Import 5 tools"));
  const rows = $$("[data-outcome]");
  assert.equal(rows[0]!.getAttribute("data-outcome"), "not-saved");
  assert.match(text(rows[0]!), /Names use lowercase letters/);
  assert.equal(rows.filter((row) => row.getAttribute("data-outcome") === "works").length, 4);
});

test("nothing found is said, and what a file that couldn't be read says shows too", async () => {
  gw.sources = [
    {
      id: "claude-code",
      label: "Claude Code",
      shown: "~/.claude.json",
      found: true,
      error: "It isn't valid JSON.",
      servers: [],
    },
    { id: "cursor", label: "Cursor", shown: "~/.cursor/mcp.json", found: false, servers: [] },
  ];
  await mount();
  await openAdd();
  assert.match(
    text($("[data-empty]")),
    /No other AI apps found Kinbot looked in Claude Code, Claude Desktop, Cursor and Codex\. Try Popular or Paste JSON\./,
  );
  assert.match(text(dialog()), /Claude Code : It isn't valid JSON\./);
  assert.ok(button("Import 0 tools")!.disabled);
});

// ---------- Popular ----------

test("Popular is a gallery that says what each needs, and a preset that needs nothing is added after a check", async () => {
  await mount();
  await openAdd("Popular");
  const cards = $$("[data-preset]", dialog());
  assert.ok(cards.length >= 8);
  assert.match(text($("[data-preset=linear]")!), /Linear Issues and projects Sign in with Linear/);
  assert.match(text($("[data-preset=filesystem]")!), /Pick a folder/);
  assert.match(text($("[data-preset=brave-search]")!), /Needs an API key/);
  assert.doesNotMatch(
    text($("[data-preset=playwright]")!),
    /Nothing to set up/,
    "only what asks for something is said",
  );
  assert.equal($<HTMLButtonElement>("[data-preset=github]")!.disabled, true, "github is already there");
  assert.match(text($("[data-preset=github]")!), /Already added/);
  await type(labeled("Search tools"), "browser");
  assert.deepEqual(
    $$("[data-preset]", dialog()).map((el) => el.dataset.preset),
    ["playwright"],
  );
  await click($("[data-preset=playwright]"));
  assert.match(text($("[data-preset-form]")!), /Nothing to set up/, "said once, in the chosen tool's settings");
  await click(button("Add Playwright"));
  assert.deepEqual(calls("POST", "/api/mcp/verify")[0].body, {
    name: "playwright",
    input: { enabled: true, command: "npx", args: ["@playwright/mcp@latest"], env: {} },
  });
  assert.deepEqual(calls("PUT", "/api/mcp/servers/playwright")[0].body, {
    enabled: true,
    command: "npx",
    args: ["@playwright/mcp@latest"],
    env: {},
  });
  assert.match(text($("[data-outcome=works]")!), /playwright Works · 3 tools/);
});

test("a preset asks only for what it needs: a folder, or a key that goes to the secret store", async () => {
  await mount();
  await openAdd("Popular");
  await click($("[data-preset=filesystem]"));
  await click(button("Add Filesystem"));
  assert.match(text($("[data-preset-form]")!), /Pick the folder it may use\./);
  assert.equal(calls("POST", "/api/mcp/verify").length, 0, "nothing runs with a folder missing");
  await type(labeled("Folder it may use"), "~/Documents");
  await click(button("Add Filesystem"));
  assert.deepEqual(calls("PUT", "/api/mcp/servers/filesystem")[0].body.args, [
    "-y",
    "@modelcontextprotocol/server-filesystem",
    "~/Documents",
  ]);
  await click(button("Done"));
  await openAdd("Popular");
  await click($("[data-preset=brave-search]"));
  const key = labeled<HTMLInputElement>("Brave Search API key")!;
  assert.equal(key.type, "password");
  await type(key, "BSA-typed-key-1");
  await click(button("Add Brave Search"));
  assert.deepEqual(calls("PUT", "/api/mcp/servers/brave-search")[0].body.env, {
    BRAVE_API_KEY: { secret: "BSA-typed-key-1" },
  });
});

test("a server that doesn't start stops the add with the reason, and Add anyway adds it", async () => {
  gw.verify = () => ({ status: 502, body: { error: "brave-search didn't start: BRAVE_API_KEY is missing." } });
  await mount();
  await openAdd("Popular");
  await click($("[data-preset=playwright]"));
  await click(button("Add Playwright"));
  assert.equal(calls("PUT", "/api/mcp/servers/playwright").length, 0, "not saved yet");
  assert.match(
    text($("[data-adder=review]")!),
    /playwright didn't start Fix it and try again, or add it anyway and fix it later\./,
  );
  assert.match(text($("[data-outcome=failed]")!), /brave-search didn't start: BRAVE_API_KEY is missing\./);
  await click(button("Add anyway"));
  assert.equal(calls("PUT", "/api/mcp/servers/playwright").length, 1);
  assert.ok($("[data-adder=done]"));
});

test("a server that needs its sign-in is added, and says so", async () => {
  gw.verify = () => ({
    status: 200,
    body: {
      supported: true,
      skipped: false,
      status: "auth-required",
      transport: "http",
      toolCount: 0,
      message: "Sign in to Linear first.",
    },
  });
  await mount();
  await openAdd("Popular");
  await click($("[data-preset=linear]"));
  await click(button("Add Linear"));
  assert.equal(calls("PUT", "/api/mcp/servers/linear").length, 1);
  assert.match(text($("[data-outcome=sign-in]")!), /Sign in to Linear first\./);
});

// ---------- Paste JSON ----------

const README = `{
  "mcpServers": {
    "github": { "url": "https://api.githubcopilot.com/mcp/" },
    "brave-search": { "command": "npx", "args": ["-y", "@brave/brave-search-mcp-server"], "env": { "BRAVE_API_KEY": "BSA-real-value-1234567890" } }
  }
}`;

test("a pasted README snippet is understood as it is typed, in plain words when it isn't", async () => {
  await mount();
  await openAdd("Paste JSON");
  const area = labeled<HTMLTextAreaElement>("Tools JSON")!;
  assert.ok(button("Verify & add")!.disabled);
  await type(area, '{ "mcpServers": { "a": { "command": "x" }\n "b": {} } }');
  assert.match(
    text($("[role=alert]", dialog())),
    /Kinbot couldn't read that That isn't valid JSON \(around line \d+\)\. Check for a missing comma, quote or bracket\./,
  );
  await type(area, README);
  assert.match(text($("[data-understood]")!), /Kinbot understood 2 tools/);
  const [github, brave] = $$("[data-pasted]");
  assert.match(text(github!), /URL · https:\/\/api\.githubcopilot\.com\/mcp\//);
  assert.match(
    text(brave!),
    /Command · npx -y @brave\/brave-search-mcp-server BRAVE_API_KEY •••••••• goes to the tools' secret store/,
  );
  assert.equal(labeled<HTMLInputElement>("Name for brave-search")!.value, "brave-search");
  assert.ok(
    !$("[data-understood]")!.innerHTML.includes("BSA-real-value"),
    "a pasted key is not drawn back under the snippet",
  );
  assert.equal(labeled<HTMLInputElement>("Name for github")!.value, "github-2", "a name that is taken gets a number");
  await type(area, '{ "mcpServers": { "w": { "type": "ws", "url": "ws://x" }, "ok": { "command": "x" } } }');
  assert.match(text($("[role=status]", dialog())), /1 tool/);
  assert.match(text(dialog()), /1 entry left out w: A WebSocket server can't run from Kinbot\./);
});

test("Verify & add checks each pasted server, then adds them with the key it carried", async () => {
  await mount();
  await openAdd("Paste JSON");
  await type(labeled("Tools JSON"), README);
  await type(labeled("Name for github"), "github-docs");
  await click(button("Verify & add 2"));
  assert.deepEqual(
    calls("POST", "/api/mcp/verify").map((req) => req.body!.name),
    ["github-docs", "brave-search"],
  );
  assert.deepEqual(calls("PUT", "/api/mcp/servers/github-docs")[0].body, {
    enabled: true,
    url: "https://api.githubcopilot.com/mcp/",
    headers: {},
  });
  assert.deepEqual(calls("PUT", "/api/mcp/servers/brave-search")[0].body.env, {
    BRAVE_API_KEY: { secret: "BSA-real-value-1234567890" },
  });
  assert.equal($$("[data-outcome=works]").length, 2);
});

test("a blank a README left (YOUR_API_KEY_HERE) is asked for, and what is typed goes as a secret", async () => {
  await mount();
  await openAdd("Paste JSON");
  await type(
    labeled("Tools JSON"),
    '{ "mcpServers": { "brave": { "command": "npx", "env": { "BRAVE_API_KEY": "YOUR_API_KEY_HERE" } } } }',
  );
  const field = labeled<HTMLInputElement>("Value for BRAVE_API_KEY in brave")!;
  assert.equal(field.placeholder, "needs a value");
  assert.match(text(dialog()), /A blank is left out: the tool is added without it/);
  await type(field, "BSA-typed-by-me");
  await click(button("Verify & add 1"));
  assert.deepEqual(calls("PUT", "/api/mcp/servers/brave")[0].body.env, {
    BRAVE_API_KEY: { secret: "BSA-typed-by-me" },
  });
});

// ---------- which bots ----------

test("Only some bots is chosen in the add dialog, and each chosen bot gets its own switch while the server is off for the rest", async () => {
  await mount();
  await openAdd("Popular");
  await click($("[data-preset=playwright]"));
  const choice = $("[data-bot-choice]", dialog())!;
  assert.equal(text($(".kin-cx-botall", choice)), "All bots you have now");
  assert.equal(allSwitch(choice).getAttribute("aria-checked"), "true", "every bot, new ones too, until it is narrowed");
  assert.deepEqual(
    $$("[data-bot]", choice).map((el) => el.dataset.bot),
    ["atlas", "dev", "beta"],
  );
  await click(allSwitch(choice));
  assert.equal(
    $("[data-bot=atlas]", choice)!.hasAttribute("data-on"),
    true,
    "narrowing starts with every bot picked, so it is never on for none",
  );
  await click(botSwitch("atlas", choice));
  await click(botSwitch("beta", choice));
  await click(button("Add Playwright"));
  // Saved on, then switched off for everyone, then on for Dev alone.
  const saved = calls("PUT", "/api/mcp/servers/playwright");
  assert.deepEqual(
    saved.map((req) => req.body.enabled),
    [true, false],
  );
  assert.deepEqual(calls("PUT", "/api/mcp/projects/p-dev/servers/playwright")[0].body, { enabled: true });
  assert.equal(calls("PUT", "/api/mcp/projects/p-atlas/servers/playwright").length, 0);
});

test("a server's faces open the choice, and changing it writes the fewest switches", async () => {
  gw.gateway = false;
  gw.servers.github = { ...SERVER };
  await mount();
  const row = $("[data-mcp=github]")!;
  assert.match(text(labeled("Choose bots for github: All bots", row)), /All bots/);
  await click(labeled("Choose bots for github: All bots", row));
  const choose = $("[data-bot-choice]")!;
  await click(allSwitch(choose));
  await click(botSwitch("dev", choose));
  await click(botSwitch("beta", choose));
  await click(button("Save"));
  // Atlas is the one picked: github is now off for everyone and on for Atlas alone.
  assert.equal(calls("PUT", "/api/mcp/servers/github").at(-1)!.body.enabled, false);
  assert.deepEqual(calls("PUT", "/api/mcp/projects/p-atlas/servers/github")[0].body, { enabled: true });
  assert.equal(calls("PUT", "/api/mcp/projects/p-dev/servers/github").length, 0);
  assert.match(text($("[data-mcp=github]")!), /Only Atlas/);
});

test("opening the choice of bots and saving without a change writes nothing", async () => {
  gw.gateway = false;
  gw.servers.github = { ...SERVER, enabled: false };
  await mount();
  await click($("[data-choose-bots=github]"));
  await click(botSwitch("atlas", $("[data-bot-choice]")!));
  await click(botSwitch("dev", $("[data-bot-choice]")!));
  await click(botSwitch("beta", $("[data-bot-choice]")!));
  assert.equal(
    allSwitch($("[data-bot-choice]")!).getAttribute("aria-checked"),
    "false",
    "every bot one by one is not all bots, new ones too",
  );
  await click(button("Save"));
  assert.equal(calls("PUT", "/api/mcp/servers/github").length, 0, "the tool's own switch stays off");
  await click($("[data-choose-bots=github]"));
  assert.equal(allSwitch($("[data-bot-choice]")!).getAttribute("aria-checked"), "false");
  const writes = calls("PUT", "/api/mcp/projects/p-atlas/servers/github").length;
  await click(button("Save"));
  assert.equal(calls("PUT", "/api/mcp/servers/github").length, 0);
  assert.equal(calls("PUT", "/api/mcp/projects/p-atlas/servers/github").length, writes);
});

test("Executor's choice is for Executor as a whole, kept as the bots that don't get it, and every app row says the same", async () => {
  await mount();
  const row = $("[data-executor-row]")!;
  await click($("[data-choose-executor-bots]", row));
  assert.match(
    text($("[data-bot-choice]")!.parentElement!),
    /Executor connects all your apps at once: a bot gets every app or none\./,
  );
  const executorChoice = $("[data-bot-choice]")!;
  assert.equal(text($(".kin-cx-botall", executorChoice)), "All bots", "no promise about new bots here");
  await click(botSwitch("dev", executorChoice));
  await click(botSwitch("beta", executorChoice));
  await click(button("Save"));
  assert.deepEqual(calls("PUT", "/api/connectors/executor-bots")[0].body, { except: ["dev", "beta"] });
  assert.match(text($("[data-choose-executor-bots]")!), /Only Atlas/);
});

test("when the gateway can't read its per-bot list, no bot is shown as getting Executor and the page says why; saving a choice fixes it", async () => {
  gw.denied = true;
  await mount();
  assert.match(text($("[data-executor-denied]")!), /Bots don't have Executor right now/);
  assert.match(text($("[data-executor-denied]")!), /Kinbot can't read which bots get Executor/);
  assert.match(text($("[data-choose-executor-bots]")!), /No bots/);
  await click($("[data-choose-executor-bots]"));
  assert.equal(allSwitch($("[data-bot-choice]")!).getAttribute("aria-checked"), "false", "no bot has it now");
  await click(allSwitch($("[data-bot-choice]")!));
  await click(button("Save"));
  assert.deepEqual(calls("PUT", "/api/connectors/executor-bots")[0].body, { except: [] });
  assert.ok(!$("[data-executor-denied]"), "the note goes once a choice is saved");
});

// ---------- first time, and the one exception ----------

test("with no tools yet, what the other apps hold is offered first, then four ways to add one", async () => {
  gw.servers = {};
  await mount();
  assert.match(
    text($("[data-found]")!),
    /We found 5 tools you already use In Claude Code \(3\), Codex \(1\), and Claude Desktop \(1\)\. Pick the ones your bots should get\./,
  );
  assert.deepEqual(
    $$("[data-way]").map((el) => el.dataset.way),
    ["import", "popular", "paste", "hand"],
  );
  await click($("[data-way=paste]"));
  assert.ok($("[data-panel=paste]"));
  await click(button("Cancel"));
  await click(button("Review and import"));
  assert.ok($("[data-panel=import]"));
});

test("a command server Codex bots can't start is named on its row, and nothing else gets a provider badge", async () => {
  gw.gateway = false; // the gateway has no sign-in to ask for here: nothing waits in the box
  gw.servers = { lost: { ...SERVER, command: "no-such-command" }, fine: { ...SERVER } };
  gw.unresolved = [{ name: "lost", command: "no-such-command" }];
  await mount();
  assert.equal(text($("[data-mcp=lost] [data-compat]")!), "Not in Codex: command not found");
  assert.ok(!$("[data-mcp=lost] [data-mcp-command]"), "the command is behind the row");
  assert.ok(!$("[data-mcp=fine] [data-compat]"));
});

test("a server with a key in its command says so in Codex's note, not 'command not found'", async () => {
  gw.gateway = false;
  gw.servers = { slack: { ...SERVER }, fine: { ...SERVER } };
  gw.unresolved = [{ name: "slack", command: "npx", reason: "key-in-args" }];
  await mount();
  assert.equal(text($("[data-mcp=slack] [data-compat]")!), "Not in Codex: it has a key in its command");
});

// ---------- what runs (the security round on #102) ----------

test("Import shows everything a server runs, in full, before anything is saved: the whole command, every plain variable, the risky ones marked", async () => {
  const long = `node ${"--flag=value ".repeat(30)}/very/long/path/to/server.js`;
  gw.sources = [
    {
      id: "cursor",
      label: "Cursor",
      shown: "~/.cursor/mcp.json",
      found: true,
      servers: [
        found("cursor||risky", "risky", long, {
          variables: [
            v("REGION", false, "eu"),
            v("NODE_OPTIONS", false, "--require /tmp/x.js"),
            v("LD_PRELOAD", false, "/tmp/evil.so"),
            v("API_TOKEN", true),
          ],
          risks: ["NODE_OPTIONS changes how the program starts and can run code of its own."],
          argSecrets: ["--token in the command"],
        }),
      ],
    },
  ];
  await mount();
  await openAdd();
  assert.match(text(dialog()), /These run on your computer when a bot uses them\./);
  const row = $("[data-server='cursor||risky']")!;
  assert.equal(text($("[data-command]", row)), long, "never cut off");
  assert.ok(!$("[data-command]", row)!.className.includes("truncate"));
  const variables = Object.fromEntries($$("[data-variable]", row).map((el) => [el.getAttribute("data-variable"), el]));
  assert.match(text(variables.REGION!), /REGION eu/);
  assert.match(text(variables.NODE_OPTIONS!), /NODE_OPTIONS --require \/tmp\/x\.js/, "a plain value is shown whole");
  assert.equal(variables.NODE_OPTIONS!.getAttribute("data-risky"), "true");
  assert.equal(variables.LD_PRELOAD!.getAttribute("data-risky"), "true");
  assert.equal(variables.REGION!.getAttribute("data-risky"), null);
  assert.match(text(variables.API_TOKEN!), /•{8} \(a key, not shown\)/);
  assert.match(text($("[data-risk]", row)), /NODE_OPTIONS changes how the program starts/);
  assert.match(text($("[data-arg-secrets]", row)), /Not copied: --token in the command/);
  assert.equal(button("Import 1 tool")!.disabled, false, "the button says how many");
});

test("Import is off for a profile of its own, with the reason in plain words and nothing to import", async () => {
  gw.unavailable = "This profile is separate from your other apps, so there is nothing to import here.";
  gw.sources = [];
  await mount();
  await openAdd();
  assert.match(text(dialog()), /Import isn't available here/);
  assert.match(text(dialog()), /separate from your other apps/);
  assert.ok(button("Import 0 tools")!.disabled);
  assert.ok(!$("[data-server]"));
  assert.equal(calls("POST", "/api/mcp/import").length, 0);
});

test("a pasted key in a command is shown masked, never as typed", async () => {
  await mount();
  await openAdd("Paste JSON");
  const KEY = joined("xox", "b-123456789012-abcdefghijkl");
  await type(
    $("textarea", dialog()),
    JSON.stringify({ mcpServers: { slack: { command: "npx", args: ["-y", "slack-mcp", "--token", KEY] } } }),
  );
  // The box holds what the person pasted; everything the page says about it is masked.
  const shown = dialog().cloneNode(true) as HTMLElement;
  shown.querySelector("textarea")?.remove();
  assert.ok(!shown.innerHTML.includes(KEY), "the key is not in what the page shows");
  assert.match(text(dialog()), /npx -y slack-mcp --token •{8}/);
  assert.match(text(dialog()), /isn't saved/);
});

// ---------- Connect, for a server that asks for a sign-in ----------

const ELEVEN = "https://mcp.elevenlabs.example.invalid/mcp";
const OAUTH = {
  status: "oauth",
  registration: "dynamic",
  authorizationServer: "https://auth.elevenlabs.example.invalid",
  scopes: [],
};
const wait = (ms: number) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
/** Pastes one URL server and waits for the address to be asked about (the probe waits for the typing to stop). */
const pasteUrl = async (url = ELEVEN, name = "elevenlabs") => {
  await mount();
  await openAdd("Paste JSON");
  await type($("textarea"), JSON.stringify({ mcpServers: { [name]: { url } } }));
  await wait(650);
  await settle();
};
const box = () => $("[data-oauth]");
const probes = () => calls("POST", "/api/mcp/probe");

test("a pasted URL is asked about once it is whole, shows a shimmer while it checks, and offers Connect when it wants a sign-in", async () => {
  gw.probes[ELEVEN] = OAUTH;
  await mount();
  await openAdd("Paste JSON");
  await type($("textarea"), JSON.stringify({ mcpServers: { elevenlabs: { url: ELEVEN } } }));
  assert.equal(probes().length, 0, "not while the typing goes on");
  await wait(100);
  const checking = box()!;
  assert.equal(checking.getAttribute("data-oauth"), "checking");
  assert.ok(checking.querySelector(".kin-skeleton, [class*=shimmer]"), "a shimmer, not a spinner");
  assert.ok(!checking.querySelector("[role=progressbar]"));
  await wait(650);
  await settle();
  assert.deepEqual(
    probes().map((req) => req.body!.url),
    [ELEVEN],
    "only the address that was typed",
  );
  assert.equal(box()!.getAttribute("data-oauth"), "needed");
  assert.match(text(box()), /This tool asks you to sign in/);
  assert.match(text(box()), /should open on auth\.elevenlabs\.example\.invalid's page/);
  assert.ok(button("Connect"));
  assert.ok(!$("[data-oauth-client]"), "no client fields when the platform registers apps itself");
});

test("Connect adds the server, opens T3's sign-in, and after the sign-in the dialog says Connected", async () => {
  gw.probes[ELEVEN] = OAUTH;
  await pasteUrl();
  await click(button("Connect"));
  const saved = calls("PUT", "/api/mcp/servers/elevenlabs");
  assert.equal(saved.length, 1, "added before the sign-in, so T3 can sign it in");
  assert.equal(saved[0]!.body!.url, ELEVEN);
  assert.equal(saved[0]!.body!.enabled, true);
  assert.equal(calls("POST", "/api/mcp/gateway/start")[0]!.body!.name, "elevenlabs");
  assert.ok(
    $$("a").some((el) =>
      el.getAttribute("href")?.startsWith("https://auth.example.invalid/authorize?server=elevenlabs"),
    ),
    "T3's sign-in page for the server",
  );
  // The browser isn't on this machine: the address after approving is pasted (T3's own flow, reused).
  await click(button("The page after approving didn't load?"));
  await type(labeled("Address after approving"), "http://localhost:3118/callback?code=abc&state=xyz");
  await click(button("Finish sign-in"));
  assert.equal(box()!.getAttribute("data-phase"), "connected");
  assert.match(text(box()), /Connected/);
  assert.match(text(box()), /Signed in with auth\.elevenlabs\.example\.invalid/);
  // The main button no longer adds it a second time.
  assert.ok(button("Verify & add")!.disabled, "nothing left for the main button to add");
  assert.equal(calls("PUT", "/api/mcp/servers/elevenlabs").length, 1);
  assert.equal(
    calls("POST", "/api/mcp/verify").length,
    0,
    "nothing was started to find out: the sign-in was the check",
  );
});

test("a platform that doesn't register apps itself asks for a Client ID, and sends it with the server", async () => {
  gw.probes[ELEVEN] = { ...OAUTH, registration: "manual" };
  await pasteUrl();
  assert.match(text($("[data-oauth-client]")), /doesn't let apps register themselves/);
  await click(button("Connect"));
  assert.match(text($("[data-oauth-failed]")), /Enter the Client ID/);
  assert.equal(calls("PUT", "/api/mcp/servers/elevenlabs").length, 0, "nothing saved without it");
  await type(labeled("Client ID"), "my-client-id");
  await type(labeled("Client secret"), "my-client-secret");
  await click(button("Try again"));
  const body = calls("PUT", "/api/mcp/servers/elevenlabs")[0]!.body!;
  assert.deepEqual(body.oauth, { clientId: "my-client-id", clientSecret: { secret: "my-client-secret" } });
});

test("a sign-in that doesn't finish says so, keeps the server, and Try again goes straight to the sign-in", async () => {
  gw.probes[ELEVEN] = OAUTH;
  await pasteUrl();
  await click(button("Connect"));
  await click(button("The page after approving didn't load?"));
  await type(labeled("Address after approving"), "http://localhost:3118/callback?error=access_denied");
  await click(button("Finish sign-in"));
  assert.match(text($("[role=alert]")), /Couldn't finish the sign-in to elevenlabs/, "T3's own words");
  // The sign-in's own Cancel is the last one on the page: the add dialog's is under it.
  await click([...document.querySelectorAll<HTMLButtonElement>("button")].filter((el) => text(el) === "Cancel").at(-1));
  assert.equal(box()!.getAttribute("data-phase"), "failed");
  assert.match(text($("[data-oauth-failed]")), /The sign-in wasn't finished/);
  await click(button("Try again"));
  assert.equal(calls("PUT", "/api/mcp/servers/elevenlabs").length, 1, "the server is already there: not saved again");
  assert.equal(calls("POST", "/api/mcp/gateway/start").length, 2);
});

test("without T3's gateway nothing can sign a server in before a chat uses it: the box says so, adds it, and leaves the sign-in to that chat", async () => {
  gw.gateway = false;
  gw.probes[ELEVEN] = OAUTH;
  await pasteUrl();
  assert.match(text($("[data-oauth-limit]")), /a sign-in can't start before a chat uses the tool/);
  assert.ok(!button("Connect"), "no Connect that couldn't connect");
  await click(button("Add now"));
  assert.equal(calls("PUT", "/api/mcp/servers/elevenlabs").length, 1);
  assert.equal(calls("POST", "/api/mcp/gateway/start").length, 0);
  assert.match(text($("[data-oauth-later]")), /sign-in page opens there/);
  assert.match(text(box()), /Added — sign in later/);
});

test("an address that needs no sign-in, wants a key, or can't be reached says which, in plain words", async () => {
  gw.probes[ELEVEN] = { status: "open" };
  await pasteUrl();
  assert.equal(box()!.getAttribute("data-oauth"), "open");
  assert.match(text(box()), /No sign-in needed/);
  assert.ok(!button("Connect"));
  await act(async () => root.unmount());
  document.body.replaceChildren();
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
  gw.probes[ELEVEN] = {
    status: "credentials",
    reason: "It asks for a key or token but not for a sign-in: add it as a header.",
  };
  await pasteUrl();
  assert.equal(box()!.getAttribute("data-oauth"), "credentials");
  assert.match(text(box()), /add it as a header/);
  await act(async () => root.unmount());
  document.body.replaceChildren();
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
  gw.probes[ELEVEN] = { status: "unreachable", reason: "It didn't answer in time." };
  await pasteUrl();
  assert.equal(box()!.getAttribute("data-oauth"), "unreachable");
  assert.match(text(box()), /Couldn't reach this address\. It didn't answer in time\./);
  const before = probes().length;
  await click(button("Check again"));
  await wait(650);
  assert.equal(probes().length, before + 1);
});

test("a Popular remote preset gets Connect too, and Done closes once it is connected", async () => {
  gw.probes["https://mcp.linear.app/mcp"] = OAUTH;
  await mount();
  await openAdd("Popular");
  await click($("[data-preset=linear]"));
  await wait(650);
  await settle();
  assert.ok(button("Connect"));
  await click(button("Connect"));
  assert.equal(calls("PUT", "/api/mcp/servers/linear").length, 1);
  await click(button("The page after approving didn't load?"));
  await type(labeled("Address after approving"), "http://localhost:1/callback?code=1");
  await click(button("Finish sign-in"));
  assert.match(text(box()), /Connected/);
  await click(button("Done"));
  assert.ok(!$("[data-add-dialog]"));
});

test("By hand: the editor asks about the URL too and Connect adds the server from it", async () => {
  gw.probes[ELEVEN] = OAUTH;
  await mount();
  await openAdd("By hand");
  await type($("input[placeholder='work-docs']"), "elevenlabs");
  await type($("input[placeholder='https://example.com/mcp']"), ELEVEN);
  await wait(650);
  await settle();
  assert.ok(button("Connect"), "inside the editor");
  await click(button("Connect"));
  assert.equal(calls("PUT", "/api/mcp/servers/elevenlabs")[0]!.body!.url, ELEVEN);
  await click(button("The page after approving didn't load?"));
  await type(labeled("Address after approving"), "http://localhost:1/callback?code=1");
  await click(button("Finish sign-in"));
  assert.match(text(box()), /Connected/);
  assert.ok(button("Done"), "the editor's own save is replaced by Done");
});

test("Connect when the server is saved but a bot's switch fails: it is not saved twice, Try again redoes only the switch, and the sign-in follows", async () => {
  gw.probes[ELEVEN] = OAUTH;
  await pasteUrl();
  const choice = $("[data-bot-choice]")!;
  await click(allSwitch(choice));
  await click(botSwitch("atlas", choice));
  await click(botSwitch("beta", choice));
  gw.failProjects = true;
  await click(button("Connect"));
  // the server's own save, then applyBots' switch of it off for everyone (a write of the same server), then the failing per-bot switch
  const afterFailure = calls("PUT", "/api/mcp/servers/elevenlabs").length;
  assert.equal(
    calls("PUT", "/api/mcp/servers/elevenlabs").filter((req) => req.body!.url === ELEVEN && req.body!.enabled === true)
      .length,
    1,
  );
  assert.equal(box()!.getAttribute("data-phase"), "failed");
  assert.match(text($("[data-oauth-failed]")), /didn't save that switch/);
  assert.equal(calls("POST", "/api/mcp/gateway/start").length, 0, "no sign-in for a server that isn't set up yet");
  gw.failProjects = false;
  await click(button("Try again"));
  assert.equal(calls("PUT", "/api/mcp/servers/elevenlabs").length, afterFailure, "not saved a second time");
  assert.equal(calls("PUT", "/api/mcp/servers/elevenlabs-2").length, 0, "and never under a second name");
  assert.ok(
    calls("PUT", "/api/mcp/projects/p-dev/servers/elevenlabs").length >= 1,
    "the switch was redone, under the saved name",
  );
  assert.equal(calls("POST", "/api/mcp/gateway/start")[0]?.body?.name, "elevenlabs");
});

test("when T3 can't be asked whether it can sign a server in, the box says so and offers Check again, not Add now", async () => {
  gw.probes[ELEVEN] = OAUTH;
  await mount();
  await openAdd("Paste JSON");
  gw.failList = true;
  await type($("textarea"), JSON.stringify({ mcpServers: { elevenlabs: { url: ELEVEN } } }));
  await wait(650);
  await settle();
  assert.match(text($("[data-oauth-list-failed]")), /couldn't ask its engine/);
  assert.ok(button("Check again"));
  assert.ok(!button("Add now") && !button("Connect"));
  assert.equal(calls("PUT", "/api/mcp/servers/elevenlabs").length, 0);
  gw.failList = false;
  await click(button("Check again"));
  await settle();
  assert.ok(button("Connect"), "after T3 answers");
  assert.ok(!$("[data-oauth-list-failed]"));
});

test("on a phone, away from the computer, the Import tab says Import works on the computer where Kinbot runs, and imports nothing", async () => {
  gw.remoteDevice = true;
  await mount();
  await openAdd();
  assert.match(text(dialog()), /Import isn't available here/);
  assert.match(text(dialog()), /Import works on the computer where Kinbot runs/);
  assert.ok(!$("[data-server]"));
  assert.ok(button("Import 0 tools")!.disabled);
  assert.equal(calls("POST", "/api/mcp/import").length, 0);
});

// fork (#112): the Memory tab's search, with the real React DOM and the real components; only HTTP is mocked. Compare DOM
// nodes with booleans, never assert.equal on an element (a failing diff of a DOM graph is gigabytes).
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
const window = domWindow(new Window({ url: "http://memory-search.test" }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLTextAreaElement",
  "HTMLInputElement",
  "Element",
  "Node",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IntersectionObserver",
])
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.getComputedStyle = (element) => window.getComputedStyle(element);
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "memory-search-test-entry",
      resolveId: (id) => (id.endsWith("virtual:memory-search-tests") ? "\0memory-search-tests" : undefined),
      load: (id) =>
        id === "\0memory-search-tests"
          ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export { MemoryTab } from ${JSON.stringify(`${src}components/Memory.tsx`)};
      export { MemorySearch } from ${JSON.stringify(`${src}components/fork/MemorySearch.tsx`)};
      export { useApp } from ${JSON.stringify(`${src}store.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:memory-search-tests", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "bot-memory-search-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  createRoot,
  MemorySearch,
  MemoryTab,
  useApp,
} = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

const bot = { slug: "alpha", name: "Alpha", mainThreadId: "t-alpha" };
const ready = { state: "ready", message: "Memory search is running.", imported: true };
const hit = (scope: string, path: string, parts: { text: string; hit: boolean }[]) => ({
  scope,
  path,
  title: path,
  snippet: parts,
});
let root,
  host,
  asked: string[],
  status: Record<string, unknown>,
  delays: Record<string, number>,
  answers: Record<string, unknown>;

beforeEach(() => {
  asked = [];
  status = ready;
  delays = {};
  answers = {
    invoices: {
      available: true,
      status: ready,
      query: "invoices",
      hits: [
        hit("bot", "notes/Invoices.md", [
          { text: "Sam pays ", hit: false },
          { text: "invoices", hit: true },
          { text: " by transfer", hit: false },
        ]),
        hit("shared", "memory/shared.md", [
          { text: "Send ", hit: false },
          { text: "invoices", hit: true },
          { text: " to Maria", hit: false },
        ]),
      ],
    },
    nothing: { available: true, status: ready, query: "nothing", hits: [] },
  };
  globalThis.fetch = (async (url: string) => {
    const text = String(url);
    asked.push(text);
    if (text === "/api/memory/status") return new Response(JSON.stringify(status), { status: 200 });
    const search = /^\/api\/bots\/alpha\/memory\/search\?q=([^&]*)&scope=(all|bot|shared)$/u.exec(text);
    if (search) {
      const query = decodeURIComponent(search[1]);
      await new Promise((resolve) => setTimeout(resolve, delays[query] ?? 0));
      if (query === "broken")
        return new Response(JSON.stringify({ error: "Memory search couldn't answer." }), { status: 502 });
      const answer = answers[query] ?? { available: true, status: ready, query, hits: [] };
      const scoped =
        search[2] === "all"
          ? answer
          : {
              ...(answer as object),
              hits: (answer as { hits: { scope: string }[] }).hits.filter((entry) => entry.scope === search[2]),
            };
      return new Response(JSON.stringify(scoped), { status: 200 });
    }
    if (text.startsWith("/api/bots/alpha/memory/page?scope=bot&path="))
      return new Response(
        JSON.stringify({
          scope: "bot",
          path: "notes/Invoices.md",
          title: "Invoices",
          body: "# Invoices\n\nInvoices go out on **Tuesdays**.\n",
        }),
        { status: 200 },
      );
    if (/^\/api\/memory\?slug=alpha$/u.test(text))
      return new Response(
        JSON.stringify({
          bot: { path: "memory/MEMORY.md", text: "# Alpha memory\n", revision: "r1" },
          shared: { path: ".botapp/shared-memory.md", text: "", revision: "r0" },
          tidyPrompt: "",
        }),
        { status: 200 },
      );
    if (text.endsWith("/memory/notes")) return new Response(JSON.stringify({ notes: [] }), { status: 200 });
    throw new Error(`unexpected request ${text}`);
  }) as typeof fetch;
  useApp.setState({ tasks: [] });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const wait = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
const input = () => host.querySelector('input[type="search"]') as HTMLInputElement;
async function type(value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    setter.call(input(), value);
    input().dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}
const radio = (label: string) =>
  [...host.querySelectorAll('[role="radio"]')].find((element) => element.textContent?.trim() === label) as
    HTMLElement | undefined;
const searches = () => asked.filter((url) => url.includes("/memory/search"));

test("it waits for words, then looks through the bot's memory and the shared one and marks what matched", async () => {
  await act(async () => root.render(h(MemorySearch, { bot })));
  await wait(20);
  assert.match(host.textContent!, /Looks through Alpha's memory, its work log and notes, and what every bot shares/);
  assert.deepEqual(searches(), []);
  assert.ok(input().getAttribute("aria-label") === "Search Alpha's memory");
  await type("invoices");
  await wait(40);
  assert.deepEqual(searches(), [], "not before the pause in typing");
  await wait(400);
  assert.deepEqual(searches(), ["/api/bots/alpha/memory/search?q=invoices&scope=all"]);
  assert.match(host.textContent!, /2 matches/);
  const marks = [...host.querySelectorAll("mark.kin-mark")].map((mark) => mark.textContent);
  assert.deepEqual(marks, ["invoices", "invoices"]);
  assert.match(host.textContent!, /Note · Invoices/);
  assert.match(host.textContent!, /Shared memory/);
  assert.ok(!host.innerHTML.includes("&lt;mark"), "no markup shown as text");
});

test("a result opens in place and loads the whole page once", async () => {
  await act(async () => root.render(h(MemorySearch, { bot })));
  await type("invoices");
  await wait(450);
  const details = host.querySelector("details") as HTMLDetailsElement;
  assert.ok(details.classList.contains("kin-disclosure"), "the disclosure's own motion and marker");
  await act(async () => {
    details.open = true;
  });
  await wait(60);
  assert.deepEqual(
    asked.filter((url) => url.includes("/memory/page")),
    ["/api/bots/alpha/memory/page?scope=bot&path=notes%2FInvoices.md"],
  );
  assert.match(details.textContent!, /Invoices go out on/);
  assert.ok(details.querySelector("strong")?.textContent === "Tuesdays");
  await act(async () => {
    details.open = false;
  });
  await wait(30);
  assert.ok(!/Invoices go out on/.test(details.textContent!), "closing drops it, so opening again reads it fresh");
});

test("the three choices narrow where it looks, and a change asks again", async () => {
  await act(async () => root.render(h(MemorySearch, { bot })));
  await type("invoices");
  await wait(450);
  assert.deepEqual(
    [...host.querySelectorAll('[role="radio"]')].map((element) => element.textContent?.trim()),
    ["Everything", "Alpha", "Shared"],
  );
  assert.ok(radio("Everything")!.getAttribute("aria-checked") === "true");
  await act(async () => radio("Shared")!.click());
  await wait(450);
  assert.equal(searches().at(-1), "/api/bots/alpha/memory/search?q=invoices&scope=shared");
  assert.match(host.textContent!, /1 match(?!es)/);
  assert.ok(radio("Shared")!.getAttribute("aria-checked") === "true");
  assert.ok(radio("Everything")!.getAttribute("aria-checked") === "false");
  assert.ok(!host.querySelector("select"), "the app's own controls, no native select");
});

test("nothing found says so; a failure says so; clearing goes back to the hint", async () => {
  await act(async () => root.render(h(MemorySearch, { bot })));
  await type("nothing");
  await wait(450);
  assert.match(host.textContent!, /Nothing found for “nothing”/);
  await type("broken");
  await wait(450);
  assert.match(host.querySelector('[role="alert"]')!.textContent!, /Couldn't search: Memory search couldn't answer/);
  const clear = host.querySelector('button[aria-label="Clear search"]') as HTMLElement;
  await act(async () => clear.click());
  await wait(50);
  assert.match(host.textContent!, /Looks through Alpha's memory/);
  assert.ok(!host.querySelector('[role="alert"]'));
  assert.ok(!host.querySelector('button[aria-label="Clear search"]'), "nothing to clear");
});

test("an answer to an older question never lands under a newer one", async () => {
  delays.invoices = 400;
  await act(async () => root.render(h(MemorySearch, { bot })));
  await type("invoices");
  await wait(300);
  await type("nothing");
  await wait(1000);
  assert.deepEqual(
    searches().map((url) => /q=([^&]*)/.exec(url)![1]),
    ["invoices", "nothing"],
  );
  assert.match(host.textContent!, /Nothing found for “nothing”/);
  assert.ok(!/2 matches/.test(host.textContent!));
});

test("while it can't search, it says so in plain words and doesn't offer a box that does nothing", async () => {
  for (const state of ["off", "not-installed", "failed"]) {
    status = { state, message: "whatever the gateway says" };
    const mount = document.createElement("div");
    host.append(mount);
    const local = createRoot(mount);
    await act(async () => local.render(h(MemorySearch, { bot })));
    await wait(30);
    assert.match(
      mount.textContent!,
      /Search (isn't available right now|stopped for now)\. Your bots still read their memory files as before\./,
      state,
    );
    assert.ok((mount.querySelector("input") as HTMLInputElement).disabled, state);
    assert.ok(!/ai-memory|aim_|127\.0\.0\.1/i.test(mount.textContent!));
    await act(async () => local.unmount());
    mount.remove();
  }
  assert.deepEqual(searches(), []);
  status = { state: "ready", message: "", imported: false };
  await act(async () => root.render(h(MemorySearch, { bot })));
  await wait(30);
  assert.match(host.textContent!, /Getting everything ready to search…/);
  assert.ok(host.querySelector(".kin-shimmer-text"), "live work shimmers, no spinner");
  assert.ok(!host.querySelector(".animate-spin"));
});

test("the Memory tab shows the search above the files, which are still edited as before", async () => {
  await act(async () => root.render(h(MemoryTab, { bot })));
  await wait(80);
  const search = host.querySelector('section[aria-label="Search memory"]')!;
  const files = host.querySelector('section[aria-label="Alpha"]')!;
  assert.ok(search && files);
  assert.ok(Boolean(search.compareDocumentPosition(files) & 4), "the search comes first");
  assert.ok(
    [...host.querySelectorAll("button")].some((button) => button.textContent?.includes("Edit")),
    "editing stays",
  );
  for (const element of host.querySelectorAll("details")) assert.ok(element.classList.contains("kin-disclosure"));
});

test("a result that failed to open loads again when it is opened again (#112 review)", async () => {
  let failures = 1;
  let pageCalls = 0;
  const before = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).startsWith("/api/bots/alpha/memory/page?")) pageCalls += 1;
    if (String(url).startsWith("/api/bots/alpha/memory/page?") && failures-- > 0)
      return new Response(JSON.stringify({ error: "The store is busy" }), { status: 502 });
    return before(url, init);
  }) as typeof fetch;
  await act(async () => root.render(h(MemorySearch, { bot })));
  await type("invoices");
  await wait(450);
  const details = host.querySelector("details") as HTMLDetailsElement;
  await act(async () => {
    details.open = true;
  });
  await wait(60);
  assert.match(details.textContent!, /Couldn't open it: The store is busy/);
  await act(async () => {
    details.open = false;
  });
  await wait(30);
  assert.ok(!/Couldn't open it/.test(details.textContent!), "closing clears the error");
  await act(async () => {
    details.open = true;
  });
  await wait(60);
  assert.match(details.textContent!, /Invoices go out on/);
  assert.equal(pageCalls, 2, "it asked again");
});

// fork: "Delete bot" (delivery 8): the dialog mounted for real in happy-dom, the gateway answered by the test. The
// red button waits for the name to be typed, "Archive instead" hides the bot, Esc and the backdrop leave it alone, and
// a bot made from a project still gets the "turn back" question.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://delete-bot.test", width: 1440, height: 900 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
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
  // The phone-only header is `display: none` on a desktop and has no boxes.
  return (this.hidden || this.closest(".bot-mobile-only-header")
    ? []
    : [{ width: 32, height: 32 }]) as unknown as DOMRectList;
};

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "fork-delete-bot-entry",
      resolveId: (id) => (id.endsWith("virtual:fork-delete-bot") ? "\0fork-delete-bot" : undefined),
      load: (id) =>
        id === "\0fork-delete-bot"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { DeleteBotDialog, confirmsDelete } from ${JSON.stringify(`${src}components/fork/DeleteBot.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:fork-delete-bot", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "fork-delete-bot-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  createRoot,
  DeleteBotDialog,
  confirmsDelete,
  useApp,
  t3,
} = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

const botOf = (slug: string, name: string, extra: Record<string, unknown> = {}) => ({
  slug,
  name,
  label: "",
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  color: "pink",
  shape: "ball",
  hidden: false,
  primary: false,
  pinned: true,
  section: null,
  workspaceRoot: `/bots/${slug}`,
  ...extra,
});
let calls: { method: string; path: string; body: unknown }[];
let bots: Record<string, any>;
let failDelete: string | null;
const json = (value: unknown, status = 200) => Response.json(value, { status });
const answer = async (path: string, init: RequestInit = {}) => {
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  calls.push({ method, path, body });
  if (path === "/api/bots/saude" && method === "DELETE") {
    if (failDelete) return json({ error: failDelete }, 500);
    delete bots.saude;
    return json({ ok: true, bots: Object.values(bots) });
  }
  if (path === "/api/bots/saude" && method === "PUT") {
    bots.saude = { ...bots.saude, ...body };
    return json(bots.saude);
  }
  if (path === "/api/bots") return json({ bots: Object.values(bots) });
  return json({});
};

let root, host;
beforeEach(() => {
  calls = [];
  failDelete = null;
  bots = { atlas: botOf("atlas", "Atlas", { primary: true }), saude: botOf("saude", "Saúde") };
  localStorage.clear();
  t3.call = async () => ({});
  t3.dispatch = async () => ({ sequence: 1 });
  globalThis.fetch = answer;
  useApp.setState({
    bots: { ...bots },
    historicalBots: {},
    threads: {},
    threadData: {},
    projects: {},
    selected: null,
    selectedThreadId: null,
    dialog: { kind: "delete-bot", slug: "saude" },
    toast: null,
  });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const render = (slug = "saude") =>
  act(async () => {
    root.render(h(DeleteBotDialog, { slug }));
    await flush();
  });
const dialog = () => document.querySelector<HTMLElement>("[data-bot-modal]");
const buttonNamed = (name: string | RegExp) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((el) =>
    typeof name === "string" ? el.textContent!.trim() === name : name.test(el.textContent!),
  );
const field = () => document.querySelector<HTMLInputElement>("[data-bot-modal] input");
const typeInto = async (el: HTMLInputElement | null, value: string) => {
  assert.ok(el, "the field exists");
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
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
const closed = () => useApp.getState().dialog === null;

test("the name has to be typed as written; spaces at the ends do not matter", () => {
  assert.ok(confirmsDelete("Saúde", "Saúde"));
  assert.ok(confirmsDelete("  Saúde ", "Saúde"));
  assert.ok(!confirmsDelete("saude", "Saúde"));
  assert.ok(!confirmsDelete("", "Saúde"));
});

test("it says what is deleted and what is kept, and asks for the name", async () => {
  await render();
  const text = dialog()!.textContent!;
  assert.match(text, /Delete Saúde\?/);
  assert.match(text, /Deleted/);
  assert.match(text, /Kept/);
  assert.match(text, /Type Saúde to confirm/);
  assert.match(text, /Prefer Archive: it hides the bot and keeps everything/);
  assert.ok(dialog()!.getAttribute("aria-label") === "Delete Saúde");
  assert.ok(buttonNamed("Delete")!.disabled, "nothing is deleted before the name is typed");
  assert.ok(document.activeElement === field(), "the field has the focus");
});

test("Delete stays off for a wrong name and deletes for the right one", async () => {
  await render();
  await typeInto(field(), "Saude");
  assert.ok(buttonNamed("Delete")!.disabled);
  await click(buttonNamed("Delete"));
  assert.ok(!calls.some((c) => c.method === "DELETE"), "a disabled button sends nothing");
  await typeInto(field(), "Saúde");
  assert.ok(!buttonNamed("Delete")!.disabled);
  await click(buttonNamed("Delete"));
  assert.ok(calls.some((c) => c.method === "DELETE" && c.path === "/api/bots/saude"));
  assert.ok(closed(), "the dialog closes once it is deleted");
});

test("Enter in the field deletes once the name matches", async () => {
  await render();
  await typeInto(field(), "Saúde");
  await act(async () => {
    field()!.form!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await flush();
  });
  assert.ok(calls.some((c) => c.method === "DELETE"));
});

test("a failed delete keeps the dialog open and says why", async () => {
  failDelete = "The folder is in use";
  await render();
  await typeInto(field(), "Saúde");
  await click(buttonNamed("Delete"));
  assert.ok(!closed());
  assert.match(String(useApp.getState().toast), /The folder is in use/);
  assert.ok(!buttonNamed("Delete")!.disabled, "it can be tried again");
});

test("Archive instead hides the bot and keeps it", async () => {
  await render();
  await click(buttonNamed("Archive instead"));
  const save = calls.find((c) => c.method === "PUT" && c.path === "/api/bots/saude");
  assert.ok(save, "the bot is saved");
  assert.ok((save.body as any).hidden === true && (save.body as any).pinned === false);
  assert.ok(!calls.some((c) => c.method === "DELETE"));
  assert.ok(closed());
});

test("the main bot is hidden through its own question", async () => {
  useApp.setState({ bots: { ...bots, saude: botOf("saude", "Saúde", { primary: true }) } });
  await render();
  await click(buttonNamed("Archive instead"));
  const next = useApp.getState().dialog as any;
  assert.ok(next?.kind === "main-bot" && next.intent.kind === "hide" && next.intent.slug === "saude");
});

test("Escape and the backdrop leave the bot alone", async () => {
  await render();
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flush();
  });
  assert.ok(closed());
  assert.ok(calls.length === 0, "nothing was sent");
  useApp.setState({ dialog: { kind: "delete-bot", slug: "saude" } });
  await act(async () => {
    dialog()!.parentElement!.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
    await flush();
  });
  assert.ok(closed());
});

test("a bot made from a project is turned back, never deleted", async () => {
  useApp.setState({ bots: { ...bots, saude: botOf("saude", "Saúde", { adopted: true }) } });
  await render();
  assert.match(dialog()!.textContent!, /Turn Saúde back into a plain project\?/);
  assert.ok(!buttonNamed("Delete"));
});

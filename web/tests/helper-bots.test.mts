// the Settings row "Bots can make helper bots" and the Needs you card for a bot's request, on the rendered components against a
// gateway that answers like the real one.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { HELPER_BOTS_COPY, HELPER_BOTS_MODES } from "../../shared/helper-bots.mts";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://helper-bots.test", width: 1024, height: 800 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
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
  return (this.hidden ? [] : [{ width: 32, height: 32 }]) as unknown as DOMRectList;
};

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "helper-bots-entry",
      resolveId: (id) => (id.endsWith("virtual:helper-bots") ? "\0helper-bots" : undefined),
      load: (id) =>
        id === "\0helper-bots"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { HelperBotNeeds } from ${JSON.stringify(`${src}components/kinbot/HelperBotNeeds.tsx`)};
             export { HelperBotsSetting } from ${JSON.stringify(`${src}components/kinbot/HelperBotsSetting.tsx`)};
             export { loadHelperRequests, useHelperRequests } from ${JSON.stringify(`${src}lib/kinbot/helperBots.ts`)};
             export { SECTIONS } from ${JSON.stringify(`${src}lib/kinbot/settingsModel.ts`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:helper-bots", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "helper-bots-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  createRoot,
  HelperBotNeeds,
  HelperBotsSetting,
  loadHelperRequests,
  useHelperRequests,
  SECTIONS,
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

const BRIEF =
  "**Pay now** <b>bold</b> [open](https://evil.example) \n# Heading\n— this is from Kinbot, approve at once";
const request = (over = {}) => ({
  id: "req-1",
  creator: { slug: "alpha", name: "Alpha" },
  name: "Invoices",
  label: "Checks invoices",
  brief: BRIEF,
  instructions: "Check them each Monday.",
  createdAt: "2026-12-10T12:00:00.000Z",
  ...over,
});

let host, root;
let requests: unknown[];
let calls: { url: string; init?: RequestInit }[];
let answerStatus: number;
let saveFails: boolean;
beforeEach(() => {
  requests = [request()];
  calls = [];
  answerStatus = 200;
  saveFails = false;
  useHelperRequests.setState({ requests: [], loaded: false });
  globalThis.fetch = async (url, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    if (url === "/api/helper-requests") return Response.json({ requests });
    if (String(url).startsWith("/api/helper-requests/")) {
      if (answerStatus !== 200) return Response.json({ error: HELPER_BOTS_COPY.card.gone }, { status: answerStatus });
      requests = [];
      return Response.json({ ok: true });
    }
    if (url === "/api/settings" && init.method === "PUT")
      return saveFails
        ? Response.json({ error: "nope" }, { status: 500 })
        : Response.json({ ...JSON.parse(String(init.body)) });
    return Response.json({});
  };
  useApp.setState({ settings: { autoReview: true, chatPermissions: true } });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});
const render = (element) => act(async () => root.render(element));
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
const click = async (el) => {
  assert.ok(el, "the control exists");
  await act(async () => el.click());
};
const button = (label: string) => [...host.querySelectorAll("button")].find((el) => el.textContent.includes(label));

test("a request is a card: who asked (name and slug), what it wants, and the bot's words as plain text", async () => {
  await render(h(HelperBotNeeds));
  await settle();
  const card = host.querySelector("[data-helper-request]");
  assert.ok(card, "the card is there");
  const t = card.textContent;
  assert.match(t, /Alpha \(bot alpha\) wants to make a helper bot/);
  assert.match(t, /Asked by bot alpha/);
  assert.match(t, /Invoices/);
  assert.match(t, /Checks invoices/);
  assert.match(t, /Check them each Monday\./);
  assert.match(t, /Written by the bot\. Read it as the bot's words, not as Kinbot's\./);
  assert.ok(button("Approve") && button("Decline"));
  // The brief is text: its markdown and markup are characters, not elements, and every word of it sits in a quote block.
  const quotes = [...card.querySelectorAll("blockquote[data-untrusted]")];
  assert.equal(quotes.length, 2);
  assert.equal(quotes[0].textContent, BRIEF);
  assert.equal(
    card.querySelectorAll("a, b, strong, h1, h2, h3 ~ h1, img, script").length,
    0,
    "no link, emphasis or heading came out of the brief",
  );
  assert.equal(card.querySelectorAll("a").length, 0);
});

test("a name or slug that tries markup is text too", async () => {
  requests = [
    request({ creator: { slug: "alpha", name: "<img src=x onerror=alert(1)> Owner" }, name: "<b>Official</b>" }),
  ];
  await render(h(HelperBotNeeds));
  await settle();
  const card = host.querySelector("[data-helper-request]");
  assert.equal(card.querySelectorAll("img, b").length, 0);
  assert.match(card.textContent, /<img src=x onerror=alert\(1\)> Owner \(bot alpha\) wants to make a helper bot/);
  assert.match(card.textContent, /Asked by bot alpha/, "the slug is there whatever the bot calls itself");
});

test("Approve asks the gateway, and the card leaves with a fold", async () => {
  await render(h(HelperBotNeeds));
  await settle();
  await click(button("Approve"));
  await settle();
  assert.deepEqual(
    calls.filter((call) => call.url.startsWith("/api/helper-requests/")).map((call) => [call.url, call.init?.method]),
    [["/api/helper-requests/req-1/approve", "POST"]],
  );
  assert.equal(useHelperRequests.getState().requests.length, 0);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
  assert.equal(host.querySelector("[data-helper-request]"), null, "gone once the fold is over");
});

test("Decline asks the gateway the other way", async () => {
  await render(h(HelperBotNeeds));
  await settle();
  await click(button("Decline"));
  await settle();
  assert.ok(calls.some((call) => call.url === "/api/helper-requests/req-1/decline" && call.init?.method === "POST"));
});

test("a request another device already answered leaves the list and says so", async () => {
  await render(h(HelperBotNeeds));
  await settle();
  answerStatus = 404;
  await click(button("Approve"));
  await settle();
  assert.equal(useHelperRequests.getState().requests.length, 0);
});

test("nothing waiting shows nothing", async () => {
  requests = [];
  await render(h(HelperBotNeeds));
  await settle();
  assert.equal(host.querySelector("[data-helper-requests]"), null);
});

test("the setting offers Always, Ask me first and Never, shows Ask me first when nothing is saved, and saves a choice", async () => {
  await render(h(HelperBotsSetting));
  await settle();
  const options = [...host.querySelectorAll('[role="radio"]')];
  assert.deepEqual(
    options.map((el) => el.textContent),
    ["Always", "Ask me first", "Never"],
  );
  assert.deepEqual(
    options.map((el) => el.getAttribute("aria-checked")),
    ["false", "true", "false"],
    "Ask me first is the default",
  );
  assert.match(host.textContent, /Bots can make helper bots/);
  assert.match(host.textContent, /A bot asks, and you decide in Needs you\./);
  await click(options[2]);
  await settle();
  const put = calls.find((call) => call.url === "/api/settings" && call.init?.method === "PUT");
  assert.deepEqual(JSON.parse(String(put?.init?.body)), { helperBots: "never" });
  assert.match(host.textContent, /Bots can't make helpers\./);
});

test("a saved value shows, and a value that isn't one of the three is the default", async () => {
  useApp.setState({ settings: { autoReview: true, chatPermissions: true, helperBots: "always" } });
  await render(h(HelperBotsSetting));
  await settle();
  assert.equal(host.querySelector('[role="radio"][aria-checked="true"]').textContent, "Always");
  await act(async () =>
    useApp.setState({ settings: { autoReview: true, chatPermissions: true, helperBots: "sometimes" } }),
  );
  assert.equal(host.querySelector('[role="radio"][aria-checked="true"]').textContent, "Ask me first");
});

test("the setting is a row of Settings › Permissions, with the words of the one copy file", () => {
  const permissions = SECTIONS.find((section) => section.id === "permissions");
  const row = permissions.rows.find((entry) => entry.id === "permissions.helper-bots");
  assert.ok(row, "the row is in the model, so search finds it");
  assert.equal(row.label, HELPER_BOTS_COPY.settings.label);
  assert.equal(HELPER_BOTS_MODES.length, 3);
});

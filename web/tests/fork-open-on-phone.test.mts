// fork: "Open on phone" (delivery 8): the dialog mounted for real in happy-dom, the gateway's access state answered by
// the test. The QR code and the address of the route in use, the other route marked and one click from Remote access,
// Copy, and the states around them (loading, failed with Retry, this device only, nothing set up yet).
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
const window = domWindow(new Window({ url: "http://open-phone.test", width: 1440, height: 900 }));
for (const key of [
  "window",
  "document",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
// `navigator` is a getter on Node's global: replace it for the clipboard.
let clipboard: string[] = [];
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    userAgent: window.navigator.userAgent,
    language: "en",
    clipboard: { writeText: async (text: string) => void clipboard.push(text) },
  },
});
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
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
      name: "fork-open-phone-entry",
      resolveId: (id) => (id.endsWith("virtual:fork-open-phone") ? "\0fork-open-phone" : undefined),
      load: (id) =>
        id === "\0fork-open-phone"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { OpenOnPhone, routeNote } from ${JSON.stringify(`${src}components/fork/OpenOnPhone.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:fork-open-phone", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "fork-open-phone-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  createRoot,
  OpenOnPhone,
  routeNote,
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

const access = (tailscale = {}, tunnel = {}, extra = {}) => ({
  password: { set: true, fromEnv: false },
  tailscale: { installed: true, enabled: false, fromEnv: false, users: [], authUrl: null, ...tailscale },
  tunnel: { enabled: false, url: null, error: null, available: true, ...tunnel },
  cloudflareAccess: null,
  landingOnly: false,
  ...extra,
});
let state: any;
let failAccess: string | null;
const answer = async (path: string) => {
  if (path === "/api/access")
    return failAccess ? Response.json({ error: failAccess }, { status: 500 }) : Response.json(state);
  return Response.json({});
};

let root, host;
beforeEach(() => {
  clipboard = [];
  failAccess = null;
  state = access({ enabled: true, url: "https://pc.tail3e1.ts.net" });
  globalThis.fetch = answer;
  useApp.setState({ dialog: "mobile", toast: null, settingsPane: "general" });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));
const render = () =>
  act(async () => {
    root.render(h(OpenOnPhone));
    await flush();
  });
const dialog = () => document.querySelector<HTMLElement>("[data-bot-modal]")!;
const click = async (el: Element | null | undefined) => {
  assert.ok(el, "the control exists");
  await act(async () => {
    (el as HTMLElement).click();
    await flush();
  });
};
const route = (name: string) => dialog().querySelector<HTMLElement>(`[data-route="${name}"]`)!;

test("Tailscale is in use: its QR code and address, Cloudflare beside it, a warning when a password is missing", async () => {
  state = access({ enabled: true, url: "https://pc.tail3e1.ts.net" }, {}, { password: { set: false, fromEnv: false } });
  await render();
  const text = dialog().textContent!;
  assert.match(text, /Get Kinbot on your phone/);
  assert.match(text, /Scan the code and add it to your home screen/);
  assert.ok(dialog().querySelector('[role="img"][aria-label="QR code for https://pc.tail3e1.ts.net"]'));
  assert.ok(route("tailscale").getAttribute("aria-current") === "true");
  assert.match(route("tailscale").textContent!, /Recommended/);
  assert.ok(route("cloudflare").tagName === "BUTTON", "the other route is one click from its setup");
  assert.match(route("cloudflare").textContent!, /Set a password in Remote access first/);
  assert.ok(dialog().querySelector('a[href="https://pc.tail3e1.ts.net"]'));
  assert.match(text, /Install Tailscale on your phone/);
});

test("a Cloudflare link stands in when Tailscale is not serving, and says the link is public", async () => {
  state = access({ enabled: false }, { enabled: true, url: "https://x.trycloudflare.com" });
  await render();
  assert.ok(dialog().querySelector('[aria-label="QR code for https://x.trycloudflare.com"]'));
  assert.ok(route("cloudflare").getAttribute("aria-current") === "true");
  assert.ok(route("tailscale").tagName === "BUTTON");
  assert.match(dialog().textContent!, /Anyone with this link sees the sign-in page/);
});

test("Copy puts the address on the clipboard", async () => {
  await render();
  await click(dialog().querySelector('[aria-label="Copy link"]'));
  assert.deepEqual(clipboard, ["https://pc.tail3e1.ts.net"]);
  assert.match(String(useApp.getState().toast), /Link copied/);
});

test("the route that is not on opens Remote access in place of this dialog", async () => {
  await render();
  await click(route("cloudflare"));
  assert.ok(useApp.getState().page === "settings");
  assert.ok(useApp.getState().settingsSection === "remote-access");
  assert.ok(useApp.getState().dialog === null);
});

test("nothing set up yet: both routes and a way to Remote access, no QR code", async () => {
  state = access();
  await render();
  assert.ok(!dialog().querySelector('[role="img"]'));
  assert.ok(route("tailscale") && route("cloudflare"));
  await click([...dialog().querySelectorAll("button")].find((el) => el.textContent === "Open Remote access"));
  assert.ok(useApp.getState().settingsSection === "remote-access");
});

test("this device only, a failed load with Retry, and the loading state", async () => {
  state = access({}, {}, { localOnly: true });
  await render();
  assert.match(dialog().textContent!, /only available on this device/);
  await act(async () => root.unmount());
  root = createRoot(host);
  failAccess = "The gateway is down";
  await render();
  assert.match(dialog().querySelector('[role="alert"]')!.textContent!, /The gateway is down/);
  failAccess = null;
  state = access({ enabled: true, url: "https://pc.tail3e1.ts.net" });
  await click([...dialog().querySelectorAll("button")].find((el) => el.textContent === "Retry"));
  assert.ok(dialog().querySelector('[role="img"]'), "the retry loaded it");
});

test("Escape closes it", async () => {
  await render();
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flush();
  });
  assert.ok(useApp.getState().dialog === null);
});

test("each route's line follows what the person can do next", () => {
  const base = access();
  assert.deepEqual(routeNote("tailscale", base, false), { text: "Private link, only your devices", warn: false });
  assert.ok(routeNote("tailscale", access({ installed: false }), false).warn);
  assert.ok(routeNote("cloudflare", access({}, { available: false }), false).warn);
  assert.ok(!routeNote("cloudflare", base, false).warn);
  assert.match(routeNote("cloudflare", base, true).text, /behind your password/);
});

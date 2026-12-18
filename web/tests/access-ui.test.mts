// The access picker on the rendered component, against a gateway that answers like the real one: the Full access
// confirmation opens for the access route's own 409 (code `confirm-full-access`) and for no other 409.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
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
const window = domWindow(new Window({ url: "http://access-ui.test", width: 1024, height: 800 }));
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
      name: "access-ui-entry",
      resolveId: (id) => (id.endsWith("virtual:access-ui") ? "\0access-ui" : undefined),
      load: (id) =>
        id === "\0access-ui"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { AccessSection } from ${JSON.stringify(`${src}components/kinbot/AccessLevel.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { usePerson } from ${JSON.stringify(`${src}lib/kinbot/people/personStore.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:access-ui", write: false },
});
const entry = entryChunk(bundle);
const testDir = await mkdtemp(join(tmpdir(), "access-ui-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entry.code);
const {
  createElement: h,
  act,
  createRoot,
  AccessSection,
  useApp,
  usePerson,
} = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

let root, host, puts;
let gateway: { status: number; body: unknown };
const atlas = (extra = {}) => ({ slug: "atlas", name: "Atlas", projectId: "p-atlas", mainThreadId: "main", ...extra });
const conflict = { status: 409, body: { error: "Full access needs your confirmation.", code: "confirm-full-access" } };

beforeEach(() => {
  puts = [];
  gateway = { status: 200, body: { ok: true, level: null } };
  globalThis.fetch = async (url, init: RequestInit = {}) => {
    if (url === "/api/bots/atlas/access") {
      puts.push(JSON.parse(String(init.body)));
      return Response.json(gateway.body, { status: gateway.status });
    }
    return Response.json([]); // the bot list and identities refreshed after a change
  };
  useApp.setState({ bots: {}, settings: { autoReview: true, rules: { alwaysAsk: [] } }, toast: null });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  usePerson.setState({ person: null });
  await act(async () => root.unmount());
  document.body.replaceChildren();
});
const render = (bot) => act(async () => root.render(h(AccessSection, { bot })));
const button = (text, scope = document) =>
  [...scope.querySelectorAll("button")].find((el) => el.textContent.includes(text));
const click = async (el) => {
  assert.ok(el, "the control exists");
  await act(async () => el.click());
};
const dialog = () => document.body.textContent.includes("Give Atlas full access?");

test("a stale tab: the gateway's confirm-full-access 409 opens the confirmation, and confirming resends with it", async () => {
  // This tab thinks Atlas is already at Full access, so it doesn't ask first; the gateway knows better.
  await render(atlas({ accessLevel: "full-access" }));
  gateway = conflict;
  await click(button("Full accessNever asks"));
  assert.deepEqual(puts, [{ level: "full-access" }]);
  assert.equal(dialog(), true, "the confirmation is open");
  assert.equal(useApp.getState().toast, null, "and it isn't also a toast");
  gateway = { status: 200, body: { ok: true, level: "full-access" } };
  await click(button("Give full access"));
  assert.deepEqual(puts, [{ level: "full-access" }, { level: "full-access", confirmFullAccess: true }]);
  assert.equal(dialog(), false);
});

test("Use default asks first when the default is Full access, and Cancel sends nothing", async () => {
  useApp.setState({ settings: { autoReview: false, rules: { alwaysAsk: [] } } });
  await render(atlas({ accessLevel: "ask-first" }));
  await click(button("Use default"));
  assert.equal(dialog(), true);
  assert.deepEqual(puts, [], "nothing was sent before the answer");
  await click(button("Cancel"));
  assert.equal(dialog(), false);
  assert.deepEqual(puts, []);
  await click(button("Use default"));
  await click(button("Give full access"));
  assert.deepEqual(puts, [{ level: null, confirmFullAccess: true }]);
});

test("a stale Use default: the default became Full access elsewhere, the gateway asks, and confirming resends", async () => {
  await render(atlas({ accessLevel: "ask-first" })); // this tab's default is Auto-review, so it doesn't ask
  gateway = conflict;
  await click(button("Use default"));
  assert.deepEqual(puts, [{ level: null }]);
  assert.equal(dialog(), true);
  gateway = { status: 200, body: { ok: true, level: null } };
  await click(button("Give full access"));
  assert.deepEqual(puts, [{ level: null }, { level: null, confirmFullAccess: true }]);
});

test("any other 409 is an ordinary failure: no confirmation, the message is shown", async () => {
  await render(atlas({ accessLevel: "ask-first" }));
  gateway = { status: 409, body: { error: "This address now points to a different T3 Code environment" } };
  await click(button("Full accessNever asks")); // asks first on this tab, as it should
  await click(button("Give full access"));
  assert.equal(dialog(), false, "the confirmation closed and didn't come back for a 409 without the access code");
  assert.match(useApp.getState().toast ?? "", /different T3 Code environment/);
  assert.deepEqual(puts, [{ level: "full-access", confirmFullAccess: true }]);
});

test("a level that hasn't reached T3 yet says so, and says nothing once it has", async () => {
  await render(atlas({ accessLevel: "ask-first", accessPending: true }));
  assert.match(host.textContent, /Not applied yet, retrying/);
  await render(atlas({ accessLevel: "ask-first" }));
  assert.doesNotMatch(host.textContent, /Not applied yet/);
});

test("the full-access confirmation wears the bot's face and its confirm button is amber, not neutral", async () => {
  useApp.setState({ settings: { autoReview: false, rules: { alwaysAsk: ["Purchases over $50"] } } });
  await render(atlas({ accessLevel: "ask-first", shape: "sphere", color: "green" }));
  await click(button("Use default"));
  assert.equal(dialog(), true);
  const confirm = button("Give full access");
  assert.ok(confirm.className.includes("bg-warn"), "an action that stops asking is amber");
  // Its ink is on-warn, a colour Tailwind only builds when the theme names it; without it the button keeps the pill's
  // white text (#fff on amber, unreadable in the light theme).
  const theme = await readFile(new URL("../src/theme.css", import.meta.url), "utf8");
  const inks: string[] = confirm.className.match(/\b(?:text|bg|border)-on-[a-z-]+/g) ?? [];
  assert.ok(inks.includes("text-on-warn"), "dark ink on amber");
  for (const ink of inks) {
    const token = ink.replace(/^(?:text|bg|border)-/, "");
    assert.match(theme, new RegExp(`--color-${token}: var\\(--${token}\\);`), `${ink} is built from the theme`);
  }
  const sheet = confirm.closest("[role=dialog]") ?? document.body;
  assert.ok(sheet.querySelector(".kin-state-in"), "the bot's face is on top");
  assert.ok(sheet.textContent.includes("Purchases over $50"), "the rules it will still ask about");
  await click(button("Cancel"));
  assert.equal(dialog(), false);
});

test("for a person, Use default is off when the default is Full access: only the server's owner gives it", async () => {
  usePerson.setState({ person: { id: "p-ana", name: "Ana", memberships: [] } });
  useApp.setState({ settings: { autoReview: false, rules: { alwaysAsk: [] } } });
  await render(atlas({ accessLevel: "ask-first" }));
  const useDefault = button("Use default")!;
  assert.equal(useDefault.disabled, true);
  assert.match(useDefault.title, /Only the server owner/);
  await click(useDefault);
  assert.equal(dialog(), false);
  assert.deepEqual(puts, [], "nothing asked of the gateway");
  // With a default that isn't Full access, it is theirs to use.
  await act(async () => root.unmount());
  root = createRoot(host);
  useApp.setState({ settings: { autoReview: true, rules: { alwaysAsk: [] } } });
  await render(atlas({ accessLevel: "ask-first" }));
  assert.equal(button("Use default")!.disabled, false);
});

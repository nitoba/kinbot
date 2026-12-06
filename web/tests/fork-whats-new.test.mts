// fork: "What's new" (delivery 8): the dialog mounted for real in happy-dom, the gateway's /api/system answered by the
// test. The release's version and highlights as rows, the GitHub changelog link, "Got it", the states around them, and the
// toast after an automatic update that opens it.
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
const window = domWindow(new Window({ url: "http://whats-new.test", width: 1440, height: 900 }));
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
      name: "fork-whats-new-entry",
      resolveId: (id) => (id.endsWith("virtual:fork-whats-new") ? "\0fork-whats-new" : undefined),
      load: (id) =>
        id === "\0fork-whats-new"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { WhatsNew } from ${JSON.stringify(`${src}components/fork/WhatsNew.tsx`)};
             export { useAutoUpdateNotice } from ${JSON.stringify(`${src}components/RemoteAccess.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:fork-whats-new", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "fork-whats-new-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  createRoot,
  WhatsNew,
  useAutoUpdateNotice,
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

const pr = (n: number) => `https://github.com/nitoba/kinbot/pull/${n}`;
// What scripts/release-notes.mts writes: the header, the highlights, "Plus N more", then GitHub's list.
const BODY = `**v0.2.0** · 6 changes from 2 contributors

- **New chat, any time.** Start a fresh topic with the same bot.
- **A sidebar that grows.** ⌘B shows names and live status.
- **Access per bot.** Give one bot full access and keep the others asking first.

### Plus 3 more bug fixes.

<details>
<summary>Full changelog</summary>

## What's Changed
* Many chats per bot by @nitoba in ${pr(10)}
* Sidebar that grows by @nitoba in ${pr(11)}
* Access per bot by @nitoba in ${pr(12)}
* Fix a flaky test by @helper in ${pr(13)}
* Fix a typo by @helper in ${pr(14)}
* Bump vite by @helper in ${pr(15)}

</details>
`;
const release = (notes = BODY) => ({
  version: "0.2.0",
  url: "https://github.com/nitoba/kinbot/releases/tag/v0.2.0",
  notes,
  publishedAt: null,
});
let system: any;
let failSystem: boolean;
let dismissed: string[];
const answer = async (path: string) => {
  if (path.startsWith("/api/system/update-notice")) {
    dismissed.push(path);
    return Response.json({});
  }
  if (path.startsWith("/api/system")) {
    return failSystem ? Response.json({ error: "down" }, { status: 500 }) : Response.json(system);
  }
  return Response.json({});
};

const Harness = () => {
  useAutoUpdateNotice();
  return null;
};

let root, host;
beforeEach(() => {
  failSystem = false;
  dismissed = [];
  system = { version: "0.2.0", current: release(), latest: null, updateAvailable: false, notice: null };
  globalThis.fetch = answer;
  localStorage.clear();
  useApp.setState({
    bots: {
      atlas: { slug: "atlas", name: "Atlas", color: "green", shape: "ball", hidden: false },
      dev: { slug: "dev", name: "Dev", color: "pink", shape: "ball", hidden: false },
    },
    dialog: { kind: "whats-new" },
    toast: null,
    toastLink: null,
  });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));
const render = (component = WhatsNew) =>
  act(async () => {
    root.render(h(component));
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
const got = () => [...document.querySelectorAll("button")].find((el) => el.textContent === "Got it");

test("it shows the version, the highlights as rows and a link to the full changelog", async () => {
  await render();
  const text = dialog().textContent!;
  assert.match(text, /Version 0\.2\.0/);
  assert.match(text, /6 changes from 2 contributors/);
  assert.match(text, /What's new/);
  const rows = [...dialog().querySelectorAll("ul li")].map((li) => li.textContent);
  assert.ok(rows.some((row) => /New chat, any time/.test(row!) && /Start a fresh topic with the same bot/.test(row!)));
  assert.ok(rows.some((row) => /A sidebar that grows/.test(row!)));
  assert.ok(rows.some((row) => /Access per bot/.test(row!)));
  assert.ok(
    rows.some((row) => /Plus 3 more bug fixes/.test(row!)),
    "the release's own footer line",
  );
  const link = [...dialog().querySelectorAll("a")].find((a) => /Full changelog/.test(a.textContent!));
  assert.ok(link?.getAttribute("href") === "https://github.com/nitoba/kinbot/releases/tag/v0.2.0");
  assert.ok(link?.getAttribute("rel") === "noopener noreferrer" && link?.getAttribute("target") === "_blank");
  assert.ok(dialog().getAttribute("aria-label") === "What's new");
});

test("Got it, Escape and the backdrop close it", async () => {
  await render();
  await click(got());
  assert.ok(useApp.getState().dialog === null);
  useApp.setState({ dialog: { kind: "whats-new" } });
  await act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flush();
  });
  assert.ok(useApp.getState().dialog === null);
  useApp.setState({ dialog: { kind: "whats-new" } });
  await act(async () => {
    dialog().parentElement!.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
    await flush();
  });
  assert.ok(useApp.getState().dialog === null);
});

test("a release body is plain text: markup in a highlight is never rendered", async () => {
  system.current = release(
    `**v0.2.0** · 1 change from 1 contributor\n\n- **Safe.** <img src=x onerror=alert(1)> done\n\n<details>\n<summary>Full changelog</summary>\n\n## What's Changed\n* Safe by @nitoba in ${pr(1)}\n\n</details>\n`,
  );
  await render();
  assert.ok(!dialog().querySelector("img"));
  assert.match(dialog().textContent!, /Safe/);
});

test("with no notes it says so, and still has Got it", async () => {
  system.current = release("");
  await render();
  assert.match(dialog().textContent!, /no highlights to show/);
  assert.ok(got());
});

test("it falls back to the newest release, and says so when the gateway is down", async () => {
  system.current = null;
  system.latest = release();
  await render();
  assert.match(dialog().textContent!, /Version 0\.2\.0/);
  await act(async () => root.unmount());
  root = createRoot(host);
  failSystem = true;
  await render();
  assert.match(dialog().querySelector('[role="alert"]')!.textContent!, /Couldn't load the release notes/);
  assert.ok(got(), "still closable");
});

test("the toast after an automatic update opens it, a held-back update still goes to Settings", async () => {
  system.notice = { kind: "updated", version: "0.2.0", from: "0.1.9", url: release().url, at: "2026-12-06T10:00:00Z" };
  useApp.setState({ dialog: null });
  await render(Harness);
  const link = useApp.getState().toastLink;
  assert.match(String(useApp.getState().toast), /Updated to v0\.2\.0/);
  assert.ok(link?.label === "What's new" && typeof link.open === "function");
  link.open();
  assert.deepEqual(useApp.getState().dialog, { kind: "whats-new" });
  assert.ok(dismissed.length === 1, "the notice is shown once");

  system.notice = { kind: "waited", version: "0.3.0", from: "0.2.0", url: release().url, at: "2026-12-07T10:00:00Z" };
  useApp.setState({ dialog: null, toast: null, toastLink: null });
  await act(async () => root.unmount());
  root = createRoot(host);
  await render(Harness);
  useApp.getState().toastLink!.open!();
  assert.ok(useApp.getState().page === "settings" && useApp.getState().settingsSection === "updates");
});

// (#180) A file too large to show whole says so on screen; a page too large to show says that, instead of breaking or coming out blank.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, test } from "node:test";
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
const window = domWindow(
  new Window({ url: "https://file-viewer.test/chat", settings: { enableImageFileLoading: false } }),
);
for (const key of [
  "window",
  "document",
  "navigator",
  "history",
  "location",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "PointerEvent",
  "IntersectionObserver",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "file-preview-entry",
      enforce: "pre",
      resolveId: (id) =>
        id.endsWith("virtual:file-preview")
          ? "\0file-preview"
          : id.endsWith("lib/workspaceAssets")
            ? "\0workspace-assets"
            : undefined,
      load: (id) =>
        id === "\0file-preview"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { WorkspaceResourceViewer } from ${JSON.stringify(`${src}components/WorkspaceResource.tsx`)};`
          : id === "\0workspace-assets"
            ? `export const workspaceAssetUrl = async () => "/t3/api/assets/one";`
            : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:file-preview", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "file-preview-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const { createElement: h, act, createRoot, WorkspaceResourceViewer } = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

async function open(title: string, answer: Response) {
  let asked: string | null = null;
  globalThis.fetch = (async (_url: string, init: RequestInit = {}) => {
    asked = new Headers(init.headers).get("x-kinbot-preview");
    return answer;
  }) as typeof fetch;
  const host = document.createElement("main");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      h(WorkspaceResourceViewer, {
        resource: { _tag: "attachment", attachmentId: "one" },
        title,
        onClose: () => {},
      }),
    ),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  const text = document.body.textContent ?? "";
  await act(async () => root.unmount());
  host.remove();
  return { asked: asked as string | null, text };
}

test("a text shown up to a point says so, a whole one doesn't", async () => {
  const cut = await open("log.txt", new Response("first lines", { headers: { "x-kinbot-preview-cut": "1" } }));
  assert.equal(cut.asked, "text");
  assert.ok(cut.text.includes("first lines") && cut.text.includes("Only the beginning of this file"), cut.text);
  const whole = await open("log.txt", new Response("all of it"));
  assert.ok(whole.text.includes("all of it") && !whole.text.includes("Only the beginning"), whole.text);
});

test("a page too big to show says so", async () => {
  const page = await open("report.html", new Response(null, { status: 413, headers: { "x-kinbot-preview-cut": "1" } }));
  assert.equal(page.asked, "page");
  assert.ok(page.text.includes("too big to show here"), page.text);
});
